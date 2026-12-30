package io.github.dkvkvk.verbafolio

import io.github.dkvkvk.verbafolio.data.*
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Test
import java.io.File

private const val SECRET = "端内测试 🌳"
private const val TAG = "\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\""
private const val SECOND = "\"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\""

private fun fixture(word: String, note: String = "old", stamp: Long = 1, deleted: Boolean = false) = buildJsonObject {
    put("format", SyncMerge.FORMAT)
    putJsonObject("snapshot") {
        put("format", SyncMerge.SNAPSHOT); put("study", JsonNull)
        putJsonArray("vocabulary") { addJsonObject { put("term", word); put("meaning", "test"); put("updated_at", stamp) } }
    }
    putJsonObject("web_records") {
        putJsonArray("notes") {
            addJsonObject { put("uid", "shared"); put("note", note); put("updated_at", stamp); put("deleted", deleted) }
        }
    }
}

private class Memory(var data: JsonObject) : CloudLocal {
    var commits = 0
    var fail = false
    override suspend fun read() = data
    override suspend fun commit(before: JsonObject, next: JsonObject, active: () -> Boolean): Boolean {
        if (before != data || !active()) return false
        check(!fail) { "存储不足" }
        data = next
        commits++
        return true
    }
}

private fun response(obj: JsonObject, tag: String = TAG) = MockResponse().setBody(obj.toString())
    .setHeader("Content-Type", "application/json").setHeader("ETag", tag)
private fun grant() = buildJsonObject {
    put("access", "a".repeat(43)); put("refresh", "b".repeat(43)); put("device", "c".repeat(32))
    put("archive", "d".repeat(32)); put("expires_in", 900)
}

class CloudInteropTest {
    @Test fun emailRegistrationRequiresAnInviteAndPreservesLeadingZeroes() {
        MockWebServer().use { server ->
            server.start()
            val api = VerbaApi(server.url("/").toString())
            val email = "example-registration+mobile@example.org"
            server.enqueue(response(buildJsonObject { put("email_required", true) }))
            assertTrue(api.emailRequired())
            assertEquals("/v1/accounts/registration", server.takeRequest().path)
            server.enqueue(response(buildJsonObject { put("ok", true) }))
            api.emailCode("invite-example", email)
            val sent = server.takeRequest()
            assertEquals("/v1/accounts/email-code", sent.path)
            assertFalse(sent.body.readUtf8().contains("password"))
            server.enqueue(response(grant()))
            api.signIn("phone", "tester", "mock-only", "invite-example", email, "012345")
            val request = server.takeRequest()
            assertEquals("/v1/accounts/register", request.path)
            val body = Json.parseToJsonElement(request.body.readUtf8()).jsonObject
            assertEquals(JsonPrimitive(email), body["email"])
            assertEquals(JsonPrimitive("012345"), body["email_code"])
            server.enqueue(response(grant()))
            VerbaApi(server.url("/").toString()).signIn("phone", email, "mock-only")
            assertTrue(server.takeRequest().body.readUtf8().contains(email))
        }
    }

    @Test fun managedSyncNeedsNoPassphraseAndStoresOnlyTheGrant() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val api = VerbaApi(server.url("/").toString())
            val key = "9".repeat(64)
            val id = java.security.MessageDigest.getInstance("SHA-256").digest(key.encodeToByteArray())
                .joinToString("") { "%02x".format(it.toInt() and 255) }
            server.enqueue(response(JsonObject(grant() + ("sync_mode" to JsonPrimitive("account")))))
            api.signIn("phone", "tester", "account-login")
            server.takeRequest()
            server.enqueue(response(buildJsonObject { put("archive", api.archive); put("key", key); put("key_id", id) }))
            server.enqueue(MockResponse().setResponseCode(204).setHeader("X-Archive-State", "empty"))
            server.enqueue(response(buildJsonObject { put("version", 1) }))
            val local = Memory(fixture("account"))
            assertTrue(CloudDevice(api).canAutoSync)
            assertTrue(checkNotNull(synchronize(api, local, "", automatic = true,
                confirm = { error("No manual preview for account sync") })).sent)
            assertEquals("/v1/archive/key", server.takeRequest().path)
            assertEquals("/v1/archive", server.takeRequest().path)
            val upload = server.takeRequest()
            assertEquals(id, upload.getHeader("X-Verba-Key-Id"))
            assertEquals(local.data, Crypto.decrypt(Crypto.parse(upload.body.readByteArray()), key))
            assertFalse(api.grant.toString().contains(key))
            server.enqueue(MockResponse().setResponseCode(304).setHeader("ETag", TAG))
            assertFalse(checkNotNull(synchronize(api, local, "", automatic = true)).sent)
            assertEquals(TAG, server.takeRequest().getHeader("If-None-Match"))
            server.enqueue(response(Crypto.encrypt(fixture("account", stamp = 30, deleted = true), key), SECOND))
            assertFalse(checkNotNull(synchronize(api, local, "", automatic = true)).sent)
            assertTrue(local.data.obj("web_records").getValue("notes").jsonArray[0].jsonObject["deleted"]!!.jsonPrimitive.boolean)
        }
    }

    @Test fun oldGrantResolvesBeforeChoosingUnlockForm() {
        MockWebServer().use { server ->
            server.start()
            for (mode in listOf("account", "passphrase")) {
                val d = CloudDevice(VerbaApi(server.url("/").toString(), grant()))
                assertTrue(d.api.resolvingMode && d.canCheck)
                server.enqueue(response(JsonObject(grant() + ("sync_mode" to JsonPrimitive(mode)))))
                d.resolveMode()
                assertEquals("/v1/session/refresh", server.takeRequest().path)
                assertFalse(d.api.resolvingMode)
                assertEquals(mode == "account", d.canAutoSync)
                assertEquals(mode, d.api.mode)
            }
        }
    }

    @Test fun deleteNeedsPasswordAndAnAuthenticatedSession() {
        MockWebServer().use { server ->
            server.start()
            val api = VerbaApi(server.url("/").toString())
            server.enqueue(response(grant()))
            api.signIn("phone", "sample", "Synthetic-password")
            server.takeRequest()
            server.enqueue(response(buildJsonObject { put("error", "wrong_password") }).setResponseCode(400))
            assertFalse(assertThrows(CloudFailure::class.java) { api.deleteAccount("wrong") }.revoked)
            server.takeRequest()
            server.enqueue(response(buildJsonObject { put("ok", true) }))
            api.deleteAccount("Synthetic-password")
            val request = server.takeRequest()
            assertEquals("/v1/accounts/delete", request.path)
            assertTrue(request.getHeader("Authorization")!!.startsWith("Bearer "))
            assertEquals("Synthetic-password", Json.parseToJsonElement(request.body.readUtf8()).jsonObject.str("password"))
        }
    }

    @Test fun bothDeletionDirectionsNeedPreviewAndLegacyNotesCanBeRecovered() {
        val tombstone = fixture("current", "", 14, true)
        val legacy = fixture("old").let { doc ->
            val note = JsonObject(doc.obj("web_records").rows("notes").single() - "deleted")
            JsonObject(doc + ("web_records" to buildJsonObject { putJsonArray("notes") { add(note) } }))
        }
        val merged = SyncMerge.merge(tombstone, legacy)
        assertEquals(1, CloudArchive.changes(tombstone, legacy, merged).remoteDeleted)
        assertEquals(1, CloudArchive.changes(legacy, tombstone, merged).deleted)
        val picked = CloudArchive.options(legacy, merged).single { it.field == "notes" }
        val restored = CloudArchive.recover(merged, picked)
        val note = restored.obj("web_records").rows("notes").single()
        assertEquals("false", note.str("deleted"))
        assertEquals("old", note.str("note"))
        assertEquals(merged.obj("snapshot"), restored.obj("snapshot"))
    }

    @Test fun validationAndSelectiveRestore() {
        listOf("http://remote.invalid", "https://example.org/v2", "https://user:pass@host", "https://host?x=y").forEach {
            assertThrows(IllegalArgumentException::class.java) { VerbaApi(it) }
        }
        val old = fixture("word")
        val edited = fixture("later", "", 14, true)
        val picked = CloudArchive.options(old, edited).single { it.field == "notes" }
        val recovered = CloudArchive.recover(edited, picked)
        assertEquals("old", recovered.obj("web_records").rows("notes").single().str("note"))
        assertEquals("later", recovered.obj("snapshot").rows("vocabulary").single().str("term"))
        assertEquals(CloudArchive.digest(recovered), CloudArchive.digest(SyncMerge.merge(edited, recovered)))
        for (extra in listOf("version" to JsonPrimitive("99.0.0"), "unknown" to JsonPrimitive(1))) {
            assertThrows(IllegalArgumentException::class.java) { CloudArchive.validate(JsonObject(old + extra)) }
        }
        assertEquals(CloudArchive.digest(old), CloudArchive.digest(JsonObject(old + ("updated_at" to JsonPrimitive(12)))))
    }

    @Test fun stalePreviewsAndCasDoNotOverwriteEdits() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val api = VerbaApi(server.url("/").toString())
            server.enqueue(response(grant()))
            api.signIn("phone", "sample", "Synthetic-password")
            val local = Memory(fixture("local"))
            val remote = response(Crypto.encrypt(fixture("remote"), SECRET))
            val fresh = response(Crypto.encrypt(fixture("fresh", "concurrent", 9), SECRET), SECOND)
            val unchanged = MockResponse().setResponseCode(304).setHeader("ETag", TAG)
            val saved = response(buildJsonObject { put("version", 3) }, "\"cccccccccccccccccccccccccccccccc\"")
            for (item in listOf(remote, unchanged, unchanged, MockResponse().setResponseCode(412), fresh, fresh, saved)) {
                server.enqueue(item)
            }
            var previews = 0
            val result = synchronize(api, local, SECRET, confirm = {
                if (previews++ == 0) local.data = SyncMerge.merge(local.data, fixture("late"))
                true
            })
            assertTrue(result?.clean == true)
            assertEquals(3, previews)
            assertEquals(2, local.commits)
            assertEquals(setOf("local", "remote", "fresh", "late"),
                local.data.obj("snapshot").rows("vocabulary").map { it.str("term") }.toSet())
            val puts = List(server.requestCount) { server.takeRequest() }.filter { it.method == "PUT" }
            assertEquals(listOf(TAG, SECOND), puts.map { it.getHeader("If-Match") })
            assertFalse(puts[1].body.clone().readUtf8().contains(SECRET))
            val decrypted = Crypto.decrypt(Crypto.parse(puts[1].body.readByteArray()), SECRET)
            assertEquals("concurrent", decrypted.obj("web_records").rows("notes").single().str("note"))
        }
    }

    @Test fun validationOfflineAndStorageGuards() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val api = VerbaApi(server.url("/").toString())
            server.enqueue(response(grant()))
            api.signIn("phone", "sample", "Synthetic-password")
            val original = fixture("local")
            val local = Memory(original)
            val bad = listOf(MockResponse().setResponseCode(204), MockResponse().setResponseCode(404),
                MockResponse().setResponseCode(302).setHeader("Location", server.url("/wrong")),
                response(original), response(Crypto.encrypt(original, "wrong")))
            for (response in bad) {
                server.enqueue(response)
                assertTrue(runCatching { synchronize(api, local, SECRET, automatic = true) }.isFailure)
                assertEquals(0, local.commits)
            }
            val remote = response(Crypto.encrypt(fixture("remote"), SECRET))
            server.enqueue(remote)
            local.fail = true
            assertTrue(runCatching { synchronize(api, local, SECRET, automatic = true) }.isFailure)
            assertEquals(original, local.data)
            local.fail = false
            server.enqueue(remote)
            server.enqueue(MockResponse().setResponseCode(503))
            val problem = runCatching { synchronize(api, local, SECRET, automatic = true) }.exceptionOrNull()
            assertTrue(problem is CloudFailure && problem.temporary)
            assertEquals(2, local.data.obj("snapshot").rows("vocabulary").size)
            server.enqueue(remote)
            server.enqueue(response(buildJsonObject { put("version", 2) }, SECOND))
            assertTrue(synchronize(api, local, SECRET, automatic = true)?.sent == true)
            server.enqueue(MockResponse().setResponseCode(304).setHeader("ETag", SECOND))
            assertFalse(checkNotNull(synchronize(api, local, SECRET, automatic = true)).sent)
            val puts = List(server.requestCount) { server.takeRequest() }.filter { it.method == "PUT" }
            assertEquals(2, puts.size)
            assertEquals(puts.first().getHeader("Idempotency-Key"), puts.last().getHeader("Idempotency-Key"))
            assertArrayEquals(puts.first().body.readByteArray(), puts.last().body.readByteArray())
        }
    }

    /** A disposable loopback API is provided by scripts/cloud-interop.cjs. Standalone runs use MockWebServer. */
    @Test fun crossDevice() = runBlocking {
        val path = System.getenv("VERBA_CLOUD_TEST_DIR")
        if (path == null) {
            MockWebServer().use { server ->
                server.start()
                val api = VerbaApi(server.url("/").toString())
                server.enqueue(response(grant()))
                api.signIn("phone", "sample", "Synthetic-password", "invite-test")
                server.enqueue(MockResponse().setResponseCode(204).setHeader("X-Archive-State", "empty"))
                assertTrue(runCatching { synchronize(api, Memory(fixture("only")), SECRET, automatic = true) }.isFailure)
                assertEquals(2, server.requestCount)
            }
            return@runBlocking
        }
        val cfg = Crypto.parse(File(path, "input.json").readBytes())
        require(cfg.str("url").matches(Regex("http://127[.]0[.]0[.]1:[0-9]+")))
        val api = VerbaApi(cfg.str("url"))
        api.signIn("Android", cfg.str("username"), cfg.str("password"))
        val secret = if (api.managed) "" else cfg.str("secret")
        val backupKey = if (api.managed) api.accountSecret() else secret
        val local = Memory(fixture("mobile", "", 3, true))
        val sync = checkNotNull(synchronize(api, local, secret, confirm = { true }))
        assertTrue(sync.sent && sync.clean)
        assertEquals(setOf("address", "desktop", "mobile"), local.data.obj("snapshot").rows("vocabulary").map { it.str("term") }.toSet())
        assertEquals("true", local.data.obj("web_records").rows("notes").single { it.str("uid") == "shared" }.str("deleted"))
        var backedUp = false
        val restore = synchronize(api, local, secret, version = 1, confirm = { true },
            choose = { list -> list.single { it.field == "notes" && it.key == "shared" } },
            backup = { wire ->
                assertEquals(local.data, Crypto.decrypt(wire, backupKey))
                backedUp = true
                true
            })
        assertTrue(restore?.sent == true && backedUp)
        assertFalse(checkNotNull(synchronize(api, local, secret, automatic = true)).sent)
        assertEquals(4, api.history().size)
        File(path, "mobile.json").writeText(Crypto.encrypt(local.data, backupKey).toString())
        api.logout()
    }
}
