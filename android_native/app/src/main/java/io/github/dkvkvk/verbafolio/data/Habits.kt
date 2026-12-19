package io.github.dkvkvk.verbafolio.data

import android.Manifest
import android.app.*
import android.appwidget.*
import android.content.*
import android.content.pm.PackageManager
import android.os.Build
import android.widget.RemoteViews
import androidx.work.*
import androidx.core.content.edit
import io.github.dkvkvk.verbafolio.MainActivity
import io.github.dkvkvk.verbafolio.R
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.serialization.json.JsonObject
import java.time.*
import java.util.concurrent.TimeUnit

private fun Context.prefs() = getSharedPreferences("folio", Context.MODE_PRIVATE)
private fun Context.todayIntent() = PendingIntent.getActivity(this, 39,
    Intent(this, MainActivity::class.java).setAction(MainActivity.TODAY)
        .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

internal fun Context.status(payload: JsonObject): WidgetStatus {
    val exam = prefs().getString("exam", "cet6").orEmpty()
    val settings = payload.obj("snapshot").obj("vocab_study").obj("settings")
    val goal = settings.obj("daily_goal").num("value").toInt().takeIf { it in 5..200 } ?: prefs().getInt("daily-goal", 20)
    val date = if (settings.obj("exam_target").str("value").startsWith(exam)) settings.obj("exam_date").str("value")
        else prefs().getString("exam-date-$exam", "").orEmpty()
    val status = widgetStatus(payload, goal, date)
    return if (prefs().getString("round-day", "") == LocalDate.now().toString())
        status.copy(finished = true, target = "今日一轮已完成 · " + status.target)
    else status
}

class VerbaStatusWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        WorkManager.getInstance(context).enqueueUniqueWork("folio-widget", ExistingWorkPolicy.KEEP,
            OneTimeWorkRequestBuilder<WidgetWorker>().build())
    }
    companion object {
        fun refresh(context: Context, payload: JsonObject) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(ComponentName(context, VerbaStatusWidgetProvider::class.java))
            if (ids.isEmpty()) return
            val status = context.status(payload)
            manager.updateAppWidget(ids, views(context, status))
        }

        internal fun views(context: Context, status: WidgetStatus) =
            RemoteViews(context.packageName, R.layout.status_widget).apply {
                setTextViewText(R.id.widget_words, "今日词卡  ${status.words} / ${status.goal}")
                setTextViewText(R.id.widget_streak, "连续研习  ${status.streak} 天")
                setTextViewText(R.id.widget_target, status.target)
                setOnClickPendingIntent(R.id.widget_card, context.todayIntent())
            }

    }
}

class WidgetWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        LearningStore(applicationContext).use { VerbaStatusWidgetProvider.refresh(applicationContext, it.snapshot()) }
        return Result.success()
    }
}

class ReminderWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    companion object {
        private const val NAME = "folio-daily"
        fun allowed(context: Context): Boolean {
            val manager = context.getSystemService(NotificationManager::class.java)
            return (Build.VERSION.SDK_INT < 33 || context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED) && manager.areNotificationsEnabled() &&
                manager.getNotificationChannel(NAME)?.importance != NotificationManager.IMPORTANCE_NONE
        }
        fun schedule(context: Context, enabled: Boolean, minute: Int, next: Boolean = false) {
            val manager = WorkManager.getInstance(context)
            if (!next) context.prefs().edit { putBoolean(NAME, enabled); putInt("reminder-time", minute) }
            if (!enabled) { manager.cancelUniqueWork(NAME); return }
            val now = ZonedDateTime.now()
            val time = LocalTime.of(minute / 60, minute % 60)
            val due = now.toLocalDate().atTime(time).atZone(now.zone).let { if (it <= now) it.plusDays(1) else it }
            val request = OneTimeWorkRequestBuilder<ReminderWorker>()
                .setInputData(workDataOf("date" to due.toLocalDate().toString(), "minute" to minute))
                .setInitialDelay(Duration.between(now, due).toMillis(), TimeUnit.MILLISECONDS).build()
            manager.enqueueUniqueWork(NAME, if (next) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.REPLACE, request)
        }
    }
    override suspend fun doWork(): Result {
        val ctx = applicationContext
        val prefs = ctx.prefs()
        val minute = inputData.getInt("minute", -1)
        fun current() = prefs.getBoolean(NAME, false) && prefs.getInt("reminder-time", 1260) == minute
        if (!current()) return Result.success()
        val today = LocalDate.now().toString()
        if (today == inputData.getString("date") && prefs.getString("last-reminder", "") != today) {
            val status = LearningStore(ctx).use { ctx.status(it.snapshot()) }
            if (current() && !status.silent && allowed(ctx) &&
                (Build.VERSION.SDK_INT < 33 || ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)) {
                val manager = ctx.getSystemService(NotificationManager::class.java)
                manager.createNotificationChannel(NotificationChannel(NAME, "每日研习提醒", NotificationManager.IMPORTANCE_DEFAULT))
                val notice = Notification.Builder(ctx, NAME).setContentTitle("今日研习")
                    .setSmallIcon(R.mipmap.folio_icon).setAutoCancel(true).setContentIntent(ctx.todayIntent())
                    .setContentText("词卡 ${status.words} / ${status.goal} · ${status.target}").build()
                try {
                    manager.notify(39, notice)
                    prefs.edit { putString("last-reminder", today) }
                } catch (_: SecurityException) { prefs.edit { putBoolean(NAME, false) } }
            }
        }
        if (current()) schedule(ctx, true, minute, next = true)
        return Result.success()
    }
}
