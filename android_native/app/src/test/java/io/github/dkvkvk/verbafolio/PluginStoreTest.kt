package io.github.dkvkvk.verbafolio

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.github.dkvkvk.verbafolio.data.PluginSpecs
import io.github.dkvkvk.verbafolio.data.PluginStore
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.nio.file.Files

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PluginStoreTest {
    @Test fun parsesBundledRegistryAndVerifiesOnDemandInstallAndTamperRejection(): Unit = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val bundled = context.assets.open("plugins-registry.json").bufferedReader().use { it.readText() }
        val entries = PluginSpecs.parseRegistry(bundled)
        assertEquals(18, entries.size)

        val pluginJson = """{"id":"demo-pack","name":"示例插件","version":"1.0.0","category":"备考工具","view":"guide"}"""
        val dataJson = """{"subtitle":"测试","sections":[{"group":"总览","title":"步骤","summary":"说明","points":["要点一"]}]}"""
        val pBytes = pluginJson.toByteArray(Charsets.UTF_8)
        val dBytes = dataJson.toByteArray(Charsets.UTF_8)
        val registryJson = """
            {
              "schemaVersion": 1,
              "repository": "dkvkvk/verba-folio",
              "plugins": [
                {
                  "id": "demo-pack",
                  "name": "示例插件",
                  "version": "1.0.0",
                  "category": "备考工具",
                  "tabTitle": "示例",
                  "description": "测试用扩展包",
                  "view": "guide",
                  "totalBytes": ${pBytes.size + dBytes.size},
                  "entry": { "data": "data.json" },
                  "files": [
                    { "path": "plugin.json", "bytes": ${pBytes.size}, "sha256": "${PluginSpecs.sha256Hex(pBytes)}" },
                    { "path": "data.json", "bytes": ${dBytes.size}, "sha256": "${PluginSpecs.sha256Hex(dBytes)}" }
                  ]
                }
              ]
            }
        """.trimIndent()

        var tamper = false
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when (request.path) {
                    "/plugins/demo-pack/plugin.json" -> MockResponse().setBody(pluginJson)
                    "/plugins/demo-pack/data.json" -> MockResponse().setBody(if (tamper) dataJson.replace("要点一", "篡改！") else dataJson)
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        server.start()
        try {
            val tmpDir = Files.createTempDirectory("verba-plugins-test").toFile()
            val prefs = context.getSharedPreferences("plugin-test-${System.nanoTime()}", Context.MODE_PRIVATE)
            val store = PluginStore(
                rootDir = tmpDir,
                prefs = prefs,
                bundledRegistryProvider = { registryJson },
                registryUrls = listOf(server.url("/registry.json").toString()),
                fileBases = listOf(server.url("/plugins/").toString()),
            )
            assertEquals(1, store.plugins.value.size)
            assertTrue(store.enabledPlugins().isEmpty())

            // Tampered file must fail SHA-256 verification
            tamper = true
            val failed = store.install("demo-pack")
            assertTrue(failed.isFailure)
            assertNull(store.loadPluginData("demo-pack"))

            // Clean install succeeds atomically
            tamper = false
            val ok = store.install("demo-pack")
            assertTrue(ok.isSuccess)
            assertEquals(1, store.enabledPlugins().size)
            assertNotNull(store.loadPluginData("demo-pack"))

            // Offline bundle export/import + tamper rejection + mirror validation + built-in module toggles
            val bundleJson = store.exportBundle("demo-pack").getOrThrow()
            assertTrue(bundleJson.contains(PluginSpecs.BUNDLE_FORMAT))
            val badBundle = bundleJson.replace(Regex("\"sha256\":\"[a-f0-9]{64}\""), "\"sha256\":\"${"0".repeat(64)}\"")
            assertTrue(store.importBundle(badBundle).isFailure)

            val offlineDir = Files.createTempDirectory("verba-plugins-offline-test").toFile()
            val offlineStore = PluginStore(
                rootDir = offlineDir,
                prefs = context.getSharedPreferences("plugin-offline-${System.nanoTime()}", Context.MODE_PRIVATE),
                bundledRegistryProvider = { null },
            )
            val imported = offlineStore.importBundle(bundleJson)
            assertTrue(imported.isSuccess)
            assertEquals(1, offlineStore.enabledPlugins().size)
            assertNotNull(offlineStore.loadPluginData("demo-pack"))
            offlineDir.deleteRecursively()

            assertTrue(store.setMirrorBase("http://evil.example.com/plugins").isFailure)
            assertTrue(store.setMirrorBase("https://user:pass@cdn.example.com/plugins").isFailure)
            assertEquals("https://mirror.example.com/plugins", store.setMirrorBase("https://mirror.example.com/plugins/").getOrThrow())
            assertEquals("https://mirror.example.com/plugins", store.mirrorBase.value)
            store.setMirrorBase("")
            assertEquals("", store.mirrorBase.value)

            assertFalse(store.isMinimalMode())
            store.setMinimalMode(true)
            assertTrue(store.isMinimalMode())
            assertFalse(store.isModuleEnabled("writing"))
            store.setModuleEnabled("writing", true)
            assertFalse(store.isMinimalMode())

            // Disable / Enable / Uninstall
            store.setEnabled("demo-pack", false)
            assertTrue(store.enabledPlugins().isEmpty())
            assertNull(store.loadPluginData("demo-pack"))
            store.setEnabled("demo-pack", true)
            assertEquals(1, store.enabledPlugins().size)
            store.uninstall("demo-pack")
            assertTrue(store.enabledPlugins().isEmpty())
            assertFalse(File(tmpDir, "demo-pack").exists())
            tmpDir.deleteRecursively()
        } finally {
            server.shutdown()
        }
    }

    @Test fun validatesPathsSemverAndLocalGrammarDissector() {
        assertTrue(PluginSpecs.safeRelPath("data.json"))
        assertFalse(PluginSpecs.safeRelPath("../secret.json"))
        assertFalse(PluginSpecs.safeRelPath("/abs/path"))
        assertTrue(PluginSpecs.safePluginId("root-affix-lab"))
        assertFalse(PluginSpecs.safePluginId("../evil"))
        assertTrue(PluginSpecs.compareSemver("1.2.0", "1.1.9") > 0)

        val analysis = PluginSpecs.analyzeSentence(
            "Although educators contend that tools — which evolve rapidly — distract students, evidence suggests that guidance improves reading.",
        )
        assertTrue(analysis.words >= 12)
        assertTrue(analysis.logic >= 1)
        assertTrue(analysis.clauses >= 1)
        assertTrue(analysis.inserts >= 1)
        assertTrue(analysis.advice.isNotEmpty())
    }
}
