package io.github.dkvkvk.verbafolio.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.animateOffsetAsState
import androidx.compose.animation.core.animateRectAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlin.math.roundToInt

internal val LocalTourAnchors = compositionLocalOf<SnapshotStateMap<String, Rect>> {
    mutableStateMapOf()
}

internal fun Modifier.tourTarget(anchors: MutableMap<String, Rect>, id: String): Modifier =
    onGloballyPositioned { coords ->
        if (coords.isAttached) anchors[id] = coords.boundsInRoot()
    }

private data class TourStep(
    val title: String,
    val body: String,
    val targetKey: String,
    val showExamPicker: Boolean = false,
)

private enum class ArrowSide { Top, Bottom, Left, None }

private val TourSteps = listOf(
    TourStep(
        title = "第一步 · 先选目标考试",
        body = "在这里切换四级、六级或考研。真题列表、词卡进度与考试倒计时都会同步切换。",
        targetKey = "exam",
        showExamPicker = true,
    ),
    TourStep(
        title = "第二步 · 每天从「智能一轮」开始",
        body = "选 10 / 15 / 20 分钟，自动串起「词卡温故 → 错题小练 → 阅读或写译」完整一轮。",
        targetKey = "round",
    ),
    TourStep(
        title = "第三步 · 真题案台与写译专项",
        body = "按大题分块刷真题、听录音、划词摘录，或进入「写译专项」计时写作并五维自评。",
        targetKey = "nav_Workbench",
    ),
    TourStep(
        title = "第四步 · 离线背词与熟词僻义",
        body = "内置核心词表与高频固定搭配，支持间隔记忆复习与原题例句回跳。",
        targetKey = "nav_Words",
    ),
    TourStep(
        title = "第五步 · 错题复盘与定向小练",
        body = "错题本自动归集错因标签与收藏笔记，薄弱题型可一键集中重练。",
        targetKey = "nav_Review",
    ),
    TourStep(
        title = "第六步 · 主题配色与多端加密同步",
        body = "在「我的」可切换瓷白靛蓝 / 晴空碧青 / 温润暖纸配色，管理离线包或与电脑/网页版同步。",
        targetKey = "nav_Settings",
    ),
)

@Composable
internal fun TourOverlay(model: FolioModel, anchors: SnapshotStateMap<String, Rect>) {
    var stepIndex by remember { mutableIntStateOf(0) }
    val step = TourSteps[stepIndex]
    val exam by model.exam.collectAsStateWithLifecycle()
    val mode by model.mode.collectAsStateWithLifecycle()
    val dark = mode == "dark" || (mode == "system" && isSystemInDarkTheme())
    val density = LocalDensity.current

    var rootSize by remember { mutableStateOf(IntSize.Zero) }
    var rootOrigin by remember { mutableStateOf(Offset.Zero) }
    var cardSize by remember { mutableStateOf(IntSize.Zero) }

    BackHandler { model.dismissTour() }

    val targetRect = anchors[step.targetKey]?.let { raw ->
        if (raw.width > 4f && raw.height > 4f) raw.translate(-rootOrigin.x, -rootOrigin.y) else null
    }

    val padPx = with(density) { 6.dp.toPx() }
    val gapPx = with(density) { 16.dp.toPx() }
    val arrowLenPx = with(density) { 12.dp.toPx() }
    val arrowHalfPx = with(density) { 11.dp.toPx() }
    val marginPx = with(density) { 16.dp.toPx() }
    val topInsetPx = WindowInsets.safeDrawing.getTop(density).toFloat()
    val bottomInsetPx = WindowInsets.safeDrawing.getBottom(density).toFloat()

    val spotRect = targetRect?.let { r ->
        Rect(
            left = (r.left - padPx).coerceAtLeast(4f),
            top = (r.top - padPx).coerceAtLeast(4f),
            right = (r.right + padPx).coerceAtMost((rootSize.width - 4).toFloat().coerceAtLeast(r.right)),
            bottom = (r.bottom + padPx).coerceAtMost((rootSize.height - 4).toFloat().coerceAtLeast(r.bottom)),
        )
    }

    val cw = cardSize.width.toFloat().coerceAtLeast(with(density) { 300.dp.toPx() })
    val ch = cardSize.height.toFloat().coerceAtLeast(with(density) { 210.dp.toPx() })
    val rw = rootSize.width.toFloat()
    val rh = rootSize.height.toFloat()
    val minY = topInsetPx + marginPx
    val maxY = (rh - bottomInsetPx - ch - marginPx).coerceAtLeast(minY)
    val maxX = (rw - cw - marginPx).coerceAtLeast(marginPx)

    val placement = remember(spotRect, rw, rh, cw, ch, minY, maxY, maxX) {
        if (spotRect == null || rw <= 0f || rh <= 0f) {
            Triple(
                Offset(((rw - cw) / 2f).coerceIn(marginPx, maxX), ((rh - ch) / 2f).coerceIn(minY, maxY)),
                ArrowSide.None,
                Offset.Zero,
            )
        } else {
            val isLeftRail = spotRect.center.x < rw * 0.25f && rw >= rh && spotRect.right + gapPx + cw + marginPx <= rw
            val placeAbove = !isLeftRail && (
                spotRect.center.y > rh * 0.52f ||
                    spotRect.bottom + gapPx + ch + bottomInsetPx + marginPx > rh
                )
            when {
                isLeftRail -> {
                    val x = (spotRect.right + gapPx).coerceIn(marginPx, maxX)
                    val y = (spotRect.center.y - ch / 2f).coerceIn(minY, maxY)
                    val tipY = spotRect.center.y.coerceIn(y + 28f, (y + ch - 28f).coerceAtLeast(y + 28f))
                    Triple(Offset(x, y), ArrowSide.Left, Offset(x - arrowLenPx, tipY))
                }
                placeAbove -> {
                    val x = (spotRect.center.x - cw / 2f).coerceIn(marginPx, maxX)
                    val y = (spotRect.top - gapPx - ch).coerceIn(minY, maxY)
                    val tipX = spotRect.center.x.coerceIn(x + 28f, (x + cw - 28f).coerceAtLeast(x + 28f))
                    Triple(Offset(x, y), ArrowSide.Bottom, Offset(tipX, y + ch + arrowLenPx))
                }
                else -> {
                    val x = (spotRect.center.x - cw / 2f).coerceIn(marginPx, maxX)
                    val y = (spotRect.bottom + gapPx).coerceIn(minY, maxY)
                    val tipX = spotRect.center.x.coerceIn(x + 28f, (x + cw - 28f).coerceAtLeast(x + 28f))
                    Triple(Offset(x, y), ArrowSide.Top, Offset(tipX, y - arrowLenPx))
                }
            }
        }
    }

    val cardPos = placement.first
    val arrowSide = placement.second
    val arrowTip = placement.third
    val glideSpec = spring<Offset>(dampingRatio = 0.84f, stiffness = Spring.StiffnessMediumLow)
    val rectSpec = spring<Rect>(dampingRatio = 0.84f, stiffness = Spring.StiffnessMediumLow)
    val animatedCardPos by animateOffsetAsState(cardPos, glideSpec, label = "tour-card-pos")
    val animatedArrowTip by animateOffsetAsState(arrowTip, glideSpec, label = "tour-arrow-tip")
    val animatedSpot by animateRectAsState(spotRect ?: Rect.Zero, rectSpec, label = "tour-spot")
    val animatedProgress by animateFloatAsState((stepIndex + 1f) / TourSteps.size, tween(220), label = "tour-progress")
    val primaryColor = MaterialTheme.colorScheme.primary
    val surfaceColor = MaterialTheme.colorScheme.surface
    val scrimColor = if (dark) Color(0xCC040812) else Color(0xB00B1120)

    val dirLabel = when (arrowSide) {
        ArrowSide.Top -> "↑ 指向上方区域"
        ArrowSide.Bottom -> "↓ 指向下方栏目"
        ArrowSide.Left -> "← 指向左侧栏目"
        ArrowSide.None -> "✦ 新手导览"
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .onGloballyPositioned { coords ->
                if (coords.isAttached) {
                    rootOrigin = coords.boundsInRoot().topLeft
                    rootSize = coords.size
                }
            }
            .pointerInput(Unit) { detectTapGestures {} },
    ) {
        Canvas(
            modifier = Modifier
                .fillMaxSize()
                .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen },
        ) {
            drawRect(scrimColor)

            if (spotRect != null && animatedSpot.width > 4f && animatedSpot.height > 4f) {
                val radius = CornerRadius(14.dp.toPx(), 14.dp.toPx())
                val topLeft = Offset(animatedSpot.left, animatedSpot.top)
                val size = Size(animatedSpot.width, animatedSpot.height)
                drawRoundRect(
                    color = Color.Transparent,
                    topLeft = topLeft,
                    size = size,
                    cornerRadius = radius,
                    blendMode = BlendMode.Clear,
                )
                drawRoundRect(
                    color = primaryColor.copy(alpha = 0.28f),
                    topLeft = Offset(animatedSpot.left - 2.dp.toPx(), animatedSpot.top - 2.dp.toPx()),
                    size = Size(animatedSpot.width + 4.dp.toPx(), animatedSpot.height + 4.dp.toPx()),
                    cornerRadius = CornerRadius(16.dp.toPx(), 16.dp.toPx()),
                    style = Stroke(width = 7.dp.toPx()),
                )
                drawRoundRect(
                    color = primaryColor,
                    topLeft = topLeft,
                    size = size,
                    cornerRadius = radius,
                    style = Stroke(width = 2.5.dp.toPx()),
                )
            }

            if (arrowSide != ArrowSide.None && cardSize.width > 0 && cardSize.height > 0) {
                val stroke = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
                val path = Path()
                val outline = Path()
                when (arrowSide) {
                    ArrowSide.Top -> {
                        val baseY = animatedCardPos.y + 1.5f
                        path.moveTo(animatedArrowTip.x, animatedArrowTip.y)
                        path.lineTo(animatedArrowTip.x - arrowHalfPx, baseY)
                        path.lineTo(animatedArrowTip.x + arrowHalfPx, baseY)
                        path.close()
                        outline.moveTo(animatedArrowTip.x - arrowHalfPx, baseY)
                        outline.lineTo(animatedArrowTip.x, animatedArrowTip.y)
                        outline.lineTo(animatedArrowTip.x + arrowHalfPx, baseY)
                    }
                    ArrowSide.Bottom -> {
                        val baseY = animatedCardPos.y + cardSize.height - 1.5f
                        path.moveTo(animatedArrowTip.x, animatedArrowTip.y)
                        path.lineTo(animatedArrowTip.x - arrowHalfPx, baseY)
                        path.lineTo(animatedArrowTip.x + arrowHalfPx, baseY)
                        path.close()
                        outline.moveTo(animatedArrowTip.x - arrowHalfPx, baseY)
                        outline.lineTo(animatedArrowTip.x, animatedArrowTip.y)
                        outline.lineTo(animatedArrowTip.x + arrowHalfPx, baseY)
                    }
                    ArrowSide.Left -> {
                        val baseX = animatedCardPos.x + 1.5f
                        path.moveTo(animatedArrowTip.x, animatedArrowTip.y)
                        path.lineTo(baseX, animatedArrowTip.y - arrowHalfPx)
                        path.lineTo(baseX, animatedArrowTip.y + arrowHalfPx)
                        path.close()
                        outline.moveTo(baseX, animatedArrowTip.y - arrowHalfPx)
                        outline.lineTo(animatedArrowTip.x, animatedArrowTip.y)
                        outline.lineTo(baseX, animatedArrowTip.y + arrowHalfPx)
                    }
                    ArrowSide.None -> Unit
                }
                drawPath(path, color = surfaceColor)
                drawPath(outline, color = primaryColor, style = stroke)
            }
        }

        Surface(
            modifier = Modifier
                .offset { IntOffset(animatedCardPos.x.roundToInt(), animatedCardPos.y.roundToInt()) }
                .widthIn(min = 280.dp, max = 380.dp)
                .fillMaxWidth(0.9f)
                .onSizeChanged { cardSize = it }
                .testTag("tour-card"),
            shape = RoundedCornerShape(18.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.8.dp, MaterialTheme.colorScheme.primary),
            shadowElevation = 10.dp,
        ) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = MaterialTheme.colorScheme.secondaryContainer,
                    ) {
                        Text(
                            text = dirLabel,
                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSecondaryContainer,
                        )
                    }
                    Text(
                        text = "第 ${stepIndex + 1} / ${TourSteps.size} 步",
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.primary,
                    )
                    Spacer(Modifier.weight(1f))
                    if (stepIndex < TourSteps.lastIndex) {
                        TextButton(
                            onClick = { model.dismissTour() },
                            modifier = Modifier.testTag("tour-skip"),
                            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                        ) {
                            Text("跳过")
                        }
                    }
                }

                LinearProgressIndicator(
                    progress = { animatedProgress },
                    modifier = Modifier.fillMaxWidth(),
                )

                AnimatedContent(
                    targetState = step,
                    transitionSpec = { fadeIn(tween(160)) togetherWith fadeOut(tween(100)) },
                    label = "tour-body",
                ) { currentStep ->
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(currentStep.title, style = MaterialTheme.typography.titleMedium)
                        Text(
                            currentStep.body,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        if (currentStep.showExamPicker) {
                            ExamPicker(exam, model::selectExam)
                        }
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (stepIndex > 0) {
                        OutlinedButton(onClick = { stepIndex -= 1 }) { Text("上一步") }
                    }
                    Spacer(Modifier.weight(1f))
                    Button(
                        onClick = {
                            if (stepIndex < TourSteps.lastIndex) stepIndex += 1
                            else model.dismissTour()
                        },
                        modifier = Modifier.testTag("tour-next"),
                    ) {
                        Text(if (stepIndex == TourSteps.lastIndex) "开始学习" else "下一步")
                    }
                }
            }
        }
    }
}
