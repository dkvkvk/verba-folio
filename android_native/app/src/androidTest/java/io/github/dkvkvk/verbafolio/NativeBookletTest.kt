package io.github.dkvkvk.verbafolio

import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.core.content.FileProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.dkvkvk.verbafolio.data.exportFile
import io.github.dkvkvk.verbafolio.data.writeBooklet
import io.github.dkvkvk.verbafolio.domain.ChapterPages
import io.github.dkvkvk.verbafolio.domain.Leaf
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Uses Android's PDF writer and reader, not a substitute file format or a mocked PDF stream. */
@RunWith(AndroidJUnit4::class)
class NativeBookletTest {
    @Test fun writeAndReadPaginatedChinesePdf() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val groups = listOf(
            ChapterPages("待攻克错题", List(50) { Leaf("错题 $it", listOf("请听录音作答。", "我的选择 ______")) }),
            ChapterPages("写译润色与复盘", listOf(Leaf("写作", listOf("中英混排 long paragraph ".repeat(600)))))
        )
        val file = exportFile(context, "pdf") { writeBooklet(it, groups) }
        try {
            assertTrue(file.length() > 1024)
            val uri = FileProvider.getUriForFile(context, context.packageName + ".fileprovider", file)
            assertEquals("content", uri.scheme)
            val prefix = ByteArray(5)
            context.contentResolver.openInputStream(uri)!!.use { assertEquals(5, it.read(prefix)) }
            assertEquals("%PDF-", prefix.decodeToString())
            val descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
            val renderer = PdfRenderer(descriptor)
            try {
                assertTrue(renderer.pageCount >= 4)
                for (i in 0 until renderer.pageCount) {
                    val page = renderer.openPage(i)
                    try {
                        assertEquals(595, page.width)
                        assertEquals(842, page.height)
                    } finally { page.close() }
                }
            } finally { renderer.close() }
        } finally { file.delete() }
    }
}
