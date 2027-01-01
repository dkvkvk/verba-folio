package io.github.dkvkvk.verbafolio.ui

import androidx.activity.compose.LocalActivity
import android.app.DatePickerDialog
import androidx.activity.compose.BackHandler
import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.material3.adaptive.currentWindowAdaptiveInfo
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.flow.collectLatest
import androidx.window.core.layout.WindowSizeClass
import io.github.dkvkvk.verbafolio.data.*
import io.github.dkvkvk.verbafolio.domain.*
import java.time.LocalDate
import java.time.temporal.ChronoUnit

internal val PageSpace = 18.dp

@Composable
internal fun touchPulse(model: FolioModel): () -> Unit {
    val output = LocalHapticFeedback.current
    return remember(model, output) {
        { if (model.haptics.value) output.performHapticFeedback(HapticFeedbackType.TextHandleMove) }
    }
}

internal fun folioColors(palette: String, dark: Boolean): ColorScheme {
    val paletteColors = when (palette) {
        "moss" -> if (dark) darkColorScheme(
            primary = Color(0xFF68D7DF), onPrimary = Color(0xFF071316),
            background = Color(0xFF0A1417), surface = Color(0xFF101F24),
            onSurface = Color(0xFFEDF7F7), onBackground = Color(0xFFEDF7F7),
            secondaryContainer = Color(0xFF15333B), onSecondaryContainer = Color(0xFFD6F5F7),
            surfaceVariant = Color(0xFF172C33), outline = Color(0xFF3E6A75),
        ) else lightColorScheme(
            primary = Color(0xFF0B666E), onPrimary = Color.White,
            background = Color(0xFFF5FAFA), surface = Color.White,
            onSurface = Color(0xFF0F2024), onBackground = Color(0xFF0F2024),
            secondaryContainer = Color(0xFFDEF2F4), onSecondaryContainer = Color(0xFF08484E),
            surfaceVariant = Color(0xFFEAF4F4), outline = Color(0xFF6E9298),
        )
        "paper" -> if (dark) darkColorScheme(
            primary = Color(0xFF7AD8B0), onPrimary = Color(0xFF0B1510),
            background = Color(0xFF0F1613), surface = Color(0xFF16201C),
            onSurface = Color(0xFFEEF2EE), onBackground = Color(0xFFEEF2EE),
            secondaryContainer = Color(0xFF1A352A), onSecondaryContainer = Color(0xFFDAF5E8),
            surfaceVariant = Color(0xFF1F2D27), outline = Color(0xFF4D6B5D),
        ) else lightColorScheme(
            primary = Color(0xFF1B5E46), onPrimary = Color.White,
            background = Color(0xFFF8F6F1), surface = Color(0xFFFFFEFB),
            onSurface = Color(0xFF1C241F), onBackground = Color(0xFF1C241F),
            secondaryContainer = Color(0xFFE0F0E9), onSecondaryContainer = Color(0xFF124231),
            surfaceVariant = Color(0xFFEFECE4), outline = Color(0xFF838F87),
        )
        else -> if (dark) darkColorScheme(
            primary = Color(0xFF8FB4FF), onPrimary = Color(0xFF0B1120),
            background = Color(0xFF0B1120), surface = Color(0xFF121B2E),
            onSurface = Color(0xFFF1F5F9), onBackground = Color(0xFFF1F5F9),
            secondaryContainer = Color(0xFF1B2B4E), onSecondaryContainer = Color(0xFFE2ECFF),
            surfaceVariant = Color(0xFF1A253D), outline = Color(0xFF465F8F),
        ) else lightColorScheme(
            primary = Color(0xFF2451C6), onPrimary = Color.White,
            background = Color(0xFFF6F8FC), surface = Color.White,
            onSurface = Color(0xFF0F172A), onBackground = Color(0xFF0F172A),
            secondaryContainer = Color(0xFFE6EEFF), onSecondaryContainer = Color(0xFF17388F),
            surfaceVariant = Color(0xFFEEF2F9), outline = Color(0xFF7B8CA8),
        )
    }
    return paletteColors.copy(onSurfaceVariant = paletteColors.onSurface.copy(alpha = .85f),
        primaryContainer = paletteColors.secondaryContainer, onPrimaryContainer = paletteColors.onSecondaryContainer,
        secondary = paletteColors.primary, onSecondary = paletteColors.onPrimary,
        surfaceContainer = paletteColors.surface, surfaceContainerHigh = paletteColors.surfaceVariant,
        surfaceContainerLow = paletteColors.surface, surfaceContainerHighest = paletteColors.surfaceVariant,
        outlineVariant = paletteColors.outline.copy(alpha = .35f))
}

@Composable
private fun FolioTheme(palette: String, dark: Boolean, content: @Composable () -> Unit) {
    val defaults = Typography()
    val target = remember(palette, dark) { folioColors(palette, dark) }
    val animSpec = tween<Color>(durationMillis = 220)
    val bg by animateColorAsState(target.background, animSpec, label = "theme-bg")
    val surface by animateColorAsState(target.surface, animSpec, label = "theme-surface")
    val primary by animateColorAsState(target.primary, animSpec, label = "theme-primary")
    val secondaryContainer by animateColorAsState(target.secondaryContainer, animSpec, label = "theme-container")
    val animated = target.copy(
        background = bg,
        surface = surface,
        surfaceContainer = surface,
        surfaceContainerLow = surface,
        primary = primary,
        secondary = primary,
        secondaryContainer = secondaryContainer,
        primaryContainer = secondaryContainer,
    )
    MaterialTheme(colorScheme = animated, typography = defaults.copy(
        headlineMedium = defaults.headlineMedium.copy(fontFamily = FontFamily.Serif),
        titleLarge = defaults.titleLarge.copy(fontFamily = FontFamily.Serif)), content = content)
}

@Composable
internal fun keyboardVisible(): Boolean = WindowInsets.ime.getBottom(LocalDensity.current) > 0

@Composable
fun FolioApp(model: FolioModel) {
    val page by model.page.collectAsStateWithLifecycle()
    val palette by model.theme.collectAsStateWithLifecycle()
    val mode by model.mode.collectAsStateWithLifecycle()
    val dark = mode == "dark" || (mode == "system" && isSystemInDarkTheme())
    val activity = LocalActivity.current
    SideEffect {
        activity?.window?.let { window ->
            WindowCompat.getInsetsController(window, window.decorView).apply {
                isAppearanceLightStatusBars = !dark
                isAppearanceLightNavigationBars = !dark
            }
        }
    }
    val size = currentWindowAdaptiveInfo().windowSizeClass
    val compact = !size.isWidthAtLeastBreakpoint(WindowSizeClass.WIDTH_DP_MEDIUM_LOWER_BOUND)
    val expanded = size.isWidthAtLeastBreakpoint(WindowSizeClass.WIDTH_DP_EXPANDED_LOWER_BOUND)
    // A notice from the previous tab must not cover controls on the new one.
    val snackbar = remember(page) { SnackbarHostState() }
    val preview by model.preview.collectAsStateWithLifecycle()
    LaunchedEffect(model, snackbar) { model.messages.collectLatest { snackbar.showSnackbar(it) } }
    LaunchedEffect(preview != null) { if (preview != null) snackbar.currentSnackbarData?.dismiss() }
    val paper by model.paper.collectAsStateWithLifecycle()
    val offline by model.offline.collectAsStateWithLifecycle()
    val pluginCenterOpen by model.pluginCenterOpen.collectAsStateWithLifecycle()
    val openPluginId by model.openPluginId.collectAsStateWithLifecycle()
    val pendingStudioTask by model.pendingStudioTask.collectAsStateWithLifecycle()
    val vocabImmersive by model.vocabImmersive.collectAsStateWithLifecycle()
    val hiddenModules by model.plugins.hiddenModules.collectAsStateWithLifecycle()
    LaunchedEffect(page) { if (page != Destination.Words && vocabImmersive) model.vocabImmersive.value = false }
    val visibleDestinations = remember(hiddenModules) {
        Destination.entries.filter { !(it == Destination.Review && "review" in hiddenModules) }
    }
    val drill by model.drill.collectAsStateWithLifecycle()
    val hall by model.hall.view.collectAsStateWithLifecycle()
    val round by model.rounds.active.collectAsStateWithLifecycle()
    val tourOpen by model.tourOpen.collectAsStateWithLifecycle()
    val tourAnchors = remember { mutableStateMapOf<String, Rect>() }
    val immersive = round != null || hall != null || (page == Destination.Review && drill != null) || offline || pluginCenterOpen || openPluginId != null || pendingStudioTask != null || (page == Destination.Words && vocabImmersive) || page == Destination.Workbench && paper != null
    val savedPages = androidx.compose.runtime.saveable.rememberSaveableStateHolder()
    BackHandler(page != Destination.Today && !immersive) { model.page.value = Destination.Today }
    val icons = listOf(Icons.Default.Home, Icons.AutoMirrored.Filled.List, Icons.Default.Edit, Icons.Default.Refresh, Icons.Default.Settings)
    val body: @Composable () -> Unit = {
        val session = hall
        val activePlugin = openPluginId
        val activeStudio = pendingStudioTask
        if (activeStudio != null) WritingStudio(model, activeStudio) { model.pendingStudioTask.value = null }
        else if (activePlugin != null) PluginWorkspacePage(model, activePlugin)
        else if (pluginCenterOpen) PluginsCenterPage(model)
        else if (offline && session?.paper == null && session?.report == null) OfflinePage(model)
        else if (session != null) ExamRoom(model,session)
        else if (round != null) RoundScreen(model, checkNotNull(round))
        else Crossfade(targetState = page, animationSpec = tween(180), label = "page-tab") { targetPage ->
            savedPages.SaveableStateProvider(targetPage.name) {
                when (targetPage) {
                    Destination.Today -> Dashboard(model, expanded)
                    Destination.Workbench -> Workbench(model, expanded)
                    Destination.Words -> WordsPage(model)
                    Destination.Review -> ReviewPage(model)
                    Destination.Settings -> SettingsPage(model)
                }
            }
        }
    }
    FolioTheme(palette, dark) {
        CompositionLocalProvider(LocalTourAnchors provides tourAnchors) {
            Box(Modifier.fillMaxSize()) {
                Scaffold(containerColor = MaterialTheme.colorScheme.background,
                    snackbarHost = { if (preview == null) SnackbarHost(snackbar) },
                    contentWindowInsets = WindowInsets.safeDrawing,
                    bottomBar = {
                        if (compact && !immersive && !keyboardVisible()) Column {
                            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                            NavigationBar(containerColor = MaterialTheme.colorScheme.surface, tonalElevation = 0.dp) {
                                visibleDestinations.forEach { item ->
                                    val index = Destination.entries.indexOf(item)
                                    NavigationBarItem(page == item, { model.page.value = item },
                                        modifier = Modifier.tourTarget(tourAnchors, "nav_${item.name}"),
                                        icon = { Icon(icons[index], null) }, label = { Text(item.label) })
                                }
                            }
                        }
                    }) { padding ->
                    Row(Modifier.fillMaxSize().padding(padding).consumeWindowInsets(padding)) {
                        if (!compact && !immersive) NavigationRail(containerColor = MaterialTheme.colorScheme.surface) {
                            Spacer(Modifier.height(12.dp))
                            visibleDestinations.forEach { item ->
                                val index = Destination.entries.indexOf(item)
                                NavigationRailItem(page == item, { model.page.value = item },
                                    modifier = Modifier.tourTarget(tourAnchors, "nav_${item.name}"),
                                    icon = { Icon(icons[index], null) }, label = { Text(item.label) })
                            }
                        }
                        Box(Modifier.weight(1f).fillMaxHeight().navigationBarsPadding().imePadding()) { body() }
                    }
                }
                if (tourOpen && !immersive) {
                    TourOverlay(model, tourAnchors)
                }
            }
        }
    }
}

@Composable
internal fun Heading(title: String, detail: String = "") {
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(title, style = MaterialTheme.typography.headlineMedium)
        if (detail.isNotBlank()) Text(detail, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
internal fun StudyCard(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Card(
        modifier = modifier,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
    ) {
        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp), content = content)
    }
}

@Composable
internal fun ExamPicker(exam: String, select: (String) -> Unit) {
    Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        listOf("cet4" to "四级", "cet6" to "六级", "kaoyan" to "考研").forEach { (key, label) ->
            FilterChip(exam == key, { select(key) }, { Text(label) })
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Dashboard(model: FolioModel, expanded: Boolean) {
    val state by model.archive.collectAsStateWithLifecycle()
    val loading by model.loading.collectAsStateWithLifecycle()
    val preview by model.preview.collectAsStateWithLifecycle()
    val exam by model.exam.collectAsStateWithLifecycle()
    val date by model.countdown.collectAsStateWithLifecycle()
    val goal by model.goal.collectAsStateWithLifecycle()
    val lastPaper by model.lastPaper.collectAsStateWithLifecycle()
    val position by model.studyPoint.collectAsStateWithLifecycle()
    val continuation = remember(exam, position, state, lastPaper) {
        studyContinuation(exam, position, lastPaper, state.obj("web_records").rows("compositions"),
            model.repository::header) { model.prefs.getLong("listen-$it", 0L) }
    }
    val book by model.bookTitle.collectAsStateWithLifecycle()
    val allPlugins by model.plugins.plugins.collectAsStateWithLifecycle()
    val enabledPlugins = remember(allPlugins) { allPlugins.filter { it.installed && it.enabled } }
    val count = remember(state) { Review.mistakes(state).count { !it.mastered } }
    val context = LocalContext.current
    val today = LocalDate.now()
    val status = remember(state, today, goal, date) { widgetStatus(state, goal, date, today) }
    val learned = status.words
    val streak = status.streak
    val countdown = runCatching { ChronoUnit.DAYS.between(today, LocalDate.parse(date)) }.getOrNull()
    val tourAnchors = LocalTourAnchors.current
    val countdownLabel = when {
        countdown == null -> "设置考试日期"
        countdown == 0L -> "今天考试 · 保持沉着"
        countdown > 0 -> "距离考试还有 $countdown 天"
        else -> "考试日期已过 ${-countdown} 天"
    }
    val openDatePicker = {
        val selected = runCatching { LocalDate.parse(date) }.getOrDefault(today)
        DatePickerDialog(
            context,
            { _, year, month, day -> model.date(LocalDate.of(year, month + 1, day).toString()) },
            selected.year,
            selected.monthValue - 1,
            selected.dayOfMonth,
        ).show()
    }

    val continueCard: @Composable (Modifier) -> Unit = { modifier ->
        StudyCard(modifier) {
            Text(if (continuation == null) "开始练习" else "继续学习", style = MaterialTheme.typography.titleMedium)
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        continuation?.title ?: "真题文库",
                        style = MaterialTheme.typography.bodyLarge,
                    )
                    Text(
                        continuation?.detail ?: "选一套试卷，或从一篇阅读开始",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                FilledTonalButton(onClick = { model.resumeStudy(continuation) }, modifier = Modifier.testTag("resume-study")) {
                    Text(continuation?.button ?: "选试卷")
                }
            }
            TextButton(onClick = { model.startWords() }) { Text("背词 · $book") }
        }
    }

    val progressCard: @Composable (Modifier) -> Unit = { modifier ->
        val goalFraction by animateFloatAsState(
            targetValue = (learned.toFloat() / goal.coerceAtLeast(1)).coerceIn(0f, 1f),
            animationSpec = spring(stiffness = Spring.StiffnessLow),
            label = "daily-goal-bar",
        )
        val pct = (goalFraction * 100f).toInt()
        StudyCard(modifier) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("今日目标", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                Text(
                    "$pct%",
                    style = MaterialTheme.typography.titleMedium,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
            LinearProgressIndicator(
                progress = { goalFraction },
                modifier = Modifier.fillMaxWidth().height(8.dp).clip(RoundedCornerShape(4.dp)),
                trackColor = MaterialTheme.colorScheme.surfaceVariant,
            )
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                DashboardStat("今日背词", "$learned / $goal")
                DashboardStat("待攻克错题", "$count 题")
                DashboardStat("连续学习", "$streak 天")
            }
            if (count > 0) {
                TextButton(
                    onClick = { model.page.value = Destination.Review },
                    contentPadding = PaddingValues(horizontal = 4.dp, vertical = 0.dp),
                ) { Text("去错题本复盘 →") }
            }
        }
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(PageSpace),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text("素笺研习", style = MaterialTheme.typography.headlineMedium)
                Text(
                    "${today.monthValue} 月 ${today.dayOfMonth} 日",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            IconButton(onClick = model::openTour, modifier = Modifier.testTag("open-tour")) {
                Icon(Icons.Filled.Info, contentDescription = "使用指引", tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            VerbaCloudCard(model.cloud, enabled = !loading && preview == null, compact = true)
        }
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Box(Modifier.tourTarget(tourAnchors, "exam")) { ExamPicker(exam, model::selectExam) }
            AssistChip(
                onClick = openDatePicker,
                label = { Text(countdownLabel) },
            )
        }
        val resumeFirst = !expanded && continuation != null
        if (resumeFirst) continueCard(Modifier)
        RoundLauncher(model, Modifier.tourTarget(tourAnchors, "round"))
        if (expanded) {
            Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                continueCard(Modifier.weight(1f))
                progressCard(Modifier.weight(1f))
            }
        } else {
            if (!resumeFirst) continueCard(Modifier)
            progressCard(Modifier)
        }
        if (enabledPlugins.isNotEmpty()) {
            StudyCard {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("已启用扩展", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                    TextButton({ model.pluginCenterOpen.value = true }) { Text("管理全部") }
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    enabledPlugins.take(2).forEach { st ->
                        FilledTonalButton(onClick = { model.openPluginId.value = st.entry.id }) {
                            Text(st.entry.tabTitle)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DashboardStat(label: String, value: String) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(value, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
        Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
