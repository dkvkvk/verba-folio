package io.github.dkvkvk.verbafolio.data

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.text.StaticLayout
import android.text.TextPaint
import androidx.core.content.FileProvider
import io.github.dkvkvk.verbafolio.domain.ChapterPages
import java.io.File
import java.io.OutputStream
import java.util.UUID

/** A4 in points. Move a card to a fresh page when possible; split long prose on line boundaries. */
internal fun writeBooklet(output: OutputStream, groups: List<ChapterPages>) {
    require(groups.any { it.cards.isNotEmpty() }) { "没有可导出的内容。" }
    val doc = PdfDocument()
    var page: PdfDocument.Page? = null
    fun finish() {
        val active = page ?: return
        page = null
        doc.finishPage(active)
    }
    try {
        drawBooklet(groups, { number ->
            val info = PdfDocument.PageInfo.Builder(595, 842, number).create()
            doc.startPage(info).also { page = it }.canvas
        }, ::finish)
        doc.writeTo(output)
    } finally {
        finish()
        doc.close()
    }
}

// The same paginator draws real PDF pages on a device and bitmap pages in JVM tests.
internal fun drawBooklet(groups: List<ChapterPages>, beginPage: (Int) -> Canvas, endPage: () -> Unit) {
    val heading = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = 0xff233e32.toInt(); textSize = 14f; typeface = Typeface.DEFAULT_BOLD
    }
    val body = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { textSize = 11f; color = 0xff172320.toInt() }
    val bottom = 785
    val marker = Paint()
    val tones = mapOf("yellow" to 0xffcaa34b.toInt(), "green" to 0xff6c9b71.toInt(), "blue" to 0xff678fb6.toInt())
    var number = 0
    var y = 68
    var title = ""
    fun start(): Canvas {
        val page = beginPage(++number)
        page.drawText("考前速记册    /    $title",40f,42f,heading)
        page.drawLine(40f,52f,555f,52f,heading)
        page.drawText("Verba Folio    ·    $number",40f,818f,body)
        y = 68
        return page
    }
    fun layout(text: String, paint: TextPaint) = StaticLayout.Builder.obtain(text,0,text.length,paint,515)
        .setLineSpacing(3f,1.1f).setIncludePad(false).build()
    for (group in groups) {
        if (group.cards.isEmpty()) continue
        title = group.name
        var page = start()
        fun next() {
            endPage()
            page = start()
        }
        try {
            for (card in group.cards) {
                val blocks = listOf(layout(card.title,heading),layout(card.lines.filter(String::isNotBlank).joinToString("\n"),body))
                if (y > 68 && y + blocks.sumOf { it.height } + 10 > bottom) next()
                card.highlight?.let { tones[it] }?.let { color ->
                    marker.color = color
                    page.drawRect(31f, y.toFloat(), 35f, (y + blocks.first().height).coerceAtMost(bottom).toFloat(), marker)
                }
                for (block in blocks) {
                    var line = 0
                    while (line < block.lineCount) {
                        val top = block.getLineTop(line)
                        var end = line
                        while (end < block.lineCount && block.getLineBottom(end)-top <= bottom-y) end++
                        if (line == end) { next(); continue }
                        val height = block.getLineBottom(end-1)-top
                        val canvas = page
                        canvas.save()
                        canvas.clipRect(40,y,555,y+height)
                        canvas.translate(40f,(y-top).toFloat())
                        block.draw(canvas)
                        canvas.restore()
                        y += height
                        line = end
                    }
                    y += 5
                }
                y += 9
            }
        } finally { endPage() }
    }
}

internal fun exportFile(context: Context, extension: String, write: (OutputStream) -> Unit): File {
    val dir = File(context.cacheDir,"exam-exports").apply { mkdirs() }
    dir.listFiles()?.filter { it.lastModified() < System.currentTimeMillis()-86400000L }?.forEach { it.delete() }
    val file = File(dir, "verba-"+UUID.randomUUID()+".$extension")
    try {
        file.outputStream().buffered().use(write)
        return file
    } catch (error: Exception) {
        file.delete()
        throw error
    }
}

internal fun shareExam(context: Context, file: File) {
    val uri = FileProvider.getUriForFile(context,context.packageName+".fileprovider",file)
    val send = Intent(Intent.ACTION_SEND).apply {
        type = when (file.extension) { "pdf" -> "application/pdf"; "tsv" -> "text/tab-separated-values"; else -> "text/markdown" }
        putExtra(Intent.EXTRA_STREAM,uri)
        clipData = ClipData.newRawUri("Verba Folio",uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    context.startActivity(Intent.createChooser(send,"分享本地文件"))
}
