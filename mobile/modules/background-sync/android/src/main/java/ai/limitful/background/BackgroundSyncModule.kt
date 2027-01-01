package ai.limitful.background

import android.content.Context
import android.content.Intent
import android.os.BatteryManager
import android.os.PowerManager
import android.util.Log
import androidx.core.content.ContextCompat
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val LONGEST_SYNC_MS = 10 * 60_000L

class BackgroundSyncModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private var wakeLock: PowerManager.WakeLock? = null

  private fun letGo() {
    wakeLock?.let { if (it.isHeld) it.release() }
    wakeLock = null
  }

  override fun definition() = ModuleDefinition {
    Name("BackgroundSync")

    Function("start") { title: String, text: String ->
      val intent = Intent(context, SyncService::class.java)
        .putExtra(SyncService.TITLE, title)
        .putExtra(SyncService.TEXT, text)
      try {
        ContextCompat.startForegroundService(context, intent)
      } catch (err: IllegalStateException) {
        // Android 12 and later refuse this from the background. The next sync on screen asks again.
        Log.w("BackgroundSync", "Could not start", err)
      }
      Unit
    }

    Function("stop") {
      context.stopService(Intent(context, SyncService::class.java))
      Unit
    }

    Function("hold") {
      letGo()
      val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
      wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "limitful:sync").also {
        it.setReferenceCounted(false)
        it.acquire(LONGEST_SYNC_MS)
      }
      Unit
    }

    Function("release") { letGo() }

    Function("charging") {
      (context.getSystemService(Context.BATTERY_SERVICE) as BatteryManager).isCharging
    }

    OnDestroy { letGo() }
  }
}
