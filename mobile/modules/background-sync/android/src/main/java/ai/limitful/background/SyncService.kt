package ai.limitful.background

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext

/**
 * Keeps the app alive off screen. React Native's own HeadlessJsTaskService is not used because
 * it holds the processor awake for as long as it runs, which here would be all day.
 */
class SyncService : Service() {
  private var react: ReactContext? = null
  private var task: Int? = null
  private var asked = false
  private var stopped = false

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    try {
      ServiceCompat.startForeground(
        this, NOTICE, notice(intent),
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE else 0
      )
    } catch (err: RuntimeException) {
      // Bluetooth permission taken away, or a restart Android does not allow.
      Log.w("BackgroundSync", "Could not run in the foreground", err)
      stopSelf()
      return START_NOT_STICKY
    }
    keepTimersRunning()
    return START_REDELIVER_INTENT
  }

  private fun notice(intent: Intent?): Notification {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      getSystemService(NotificationManager::class.java).createNotificationChannel(
        NotificationChannel(CHANNEL, "Background syncing", NotificationManager.IMPORTANCE_LOW)
          .apply { setShowBadge(false) }
      )
    }
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    return NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(R.drawable.limitful_sync)
      .setContentTitle(intent?.getStringExtra(TITLE) ?: "Limitful")
      .setContentText(intent?.getStringExtra(TEXT))
      .setContentIntent(open)
      .setOngoing(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .build()
  }

  /** After Android restarts the service there is no screen, so this also starts the JavaScript. */
  private fun keepTimersRunning() {
    if (asked) return
    asked = true
    val host = (application as ReactApplication).reactHost ?: return
    val running = host.currentReactContext
    if (running != null) return begin(running)
    host.addReactInstanceEventListener(object : ReactInstanceEventListener {
      override fun onReactContextInitialized(context: ReactContext) {
        host.removeReactInstanceEventListener(this)
        begin(context)
      }
    })
    host.start()
  }

  private fun begin(context: ReactContext) {
    UiThreadUtil.runOnUiThread {
      if (!stopped) {
        react = context
        task = HeadlessJsTaskContext.getInstance(context)
          .startTask(HeadlessJsTaskConfig("LimitfulSync", Arguments.createMap(), 0, true))
      }
    }
  }

  override fun onDestroy() {
    stopped = true
    val id = task
    val context = react
    if (id != null && context != null) {
      val tasks = HeadlessJsTaskContext.getInstance(context)
      if (tasks.isTaskRunning(id)) tasks.finishTask(id)
    }
    super.onDestroy()
  }

  companion object {
    const val TITLE = "title"
    const val TEXT = "text"
    private const val CHANNEL = "limitful-sync"
    private const val NOTICE = 4747
  }
}
