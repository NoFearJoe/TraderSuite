package com.mesterra.tradersuite

import android.Manifest
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.lifecycleScope
import com.mesterra.tradersuite.features.AppEnvironment
import com.mesterra.tradersuite.features.ScreenshotDemo
import com.mesterra.tradersuite.features.ui.TraderSuiteRoot
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val app get() = application as TraderSuiteApplication
    private var environment: AppEnvironment? = null

    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        app.notifications.onPermissionResult(granted)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        // Debug builds open the seeded store-screenshot demo on request (scripts/screenshots.sh); R8 drops it from release.
        val demo = BuildConfig.DEBUG && intent.getBooleanExtra(ScreenshotDemo.EXTRA_ENABLED, false)
        val environment = if (demo) {
            ScreenshotDemo.makeEnvironment(this, intent.getStringExtra(ScreenshotDemo.EXTRA_TAB))
        } else {
            app.environment
        }
        this.environment = environment
        if (BuildConfig.DEBUG) {
            intent.getStringExtra(TraderSuiteApplication.DEBUG_SUBSCRIBED_KEY)?.let {
                environment.preferences.putString(TraderSuiteApplication.DEBUG_SUBSCRIBED_KEY, it)
            }
        }
        if (!demo && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            app.notifications.attachPermissionPrompt { notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS) }
        }
        setContent { TraderSuiteRoot(environment) }
    }

    override fun onResume() {
        super.onResume()
        // A renewal, a cancellation or a purchase made elsewhere shows up here.
        lifecycleScope.launch { environment?.billing?.refresh() }
    }

    override fun onDestroy() {
        app.notifications.attachPermissionPrompt(null)
        super.onDestroy()
    }
}
