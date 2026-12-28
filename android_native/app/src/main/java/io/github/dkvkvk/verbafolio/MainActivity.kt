package io.github.dkvkvk.verbafolio

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import android.content.Intent
import androidx.activity.viewModels
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import io.github.dkvkvk.verbafolio.ui.FolioModel
import io.github.dkvkvk.verbafolio.ui.FolioApp

class MainActivity : ComponentActivity() {
    // Bind to this activity's Application, even when the process hosts multiple test applications.
    private val model by viewModels<FolioModel> {
        viewModelFactory { initializer { FolioModel(application) } }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (savedInstanceState == null && intent.action == OFFLINE) model.offline.value = true
        setContent { FolioApp(model) }
    }

    override fun onResume() {
        super.onResume()
        model.cloud.resume()
    }

    override fun onPause() {
        model.cloud.pause()
        super.onPause()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action == TODAY) {
            model.offline.value = false
            model.page.value = io.github.dkvkvk.verbafolio.ui.Destination.Today
        }
        if (intent.action == OFFLINE) model.offline.value = true
    }

    companion object {
        const val TODAY = "io.github.dkvkvk.verbafolio.TODAY"
        const val OFFLINE = "io.github.dkvkvk.verbafolio.OFFLINE"
    }
}
