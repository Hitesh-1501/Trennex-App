package com.example.trennex.appcheck

import android.content.Context
import android.util.Log
import com.example.trennex.BuildConfig
import com.google.firebase.FirebaseApp
import com.google.firebase.appcheck.FirebaseAppCheck

/** Called by Application before repositories, Workers, or Firebase service instances are used. */
object AppCheckRuntime {
    private const val TAG = "TrenNexAppCheck"
    private val gate = AppCheckInitializationGate()

    fun initialize(context: Context) {
        val app = try {
            FirebaseApp.initializeApp(context.applicationContext)
        } catch (_: Exception) {
            null
        }
        if (app == null) {
            Log.w(TAG, "App Check setup skipped: Firebase application unavailable")
            return
        }
        val environment = AppCheckEnvironment(
            buildType = BuildConfig.BUILD_TYPE,
            projectId = app.options.projectId,
            packageName = BuildConfig.APPLICATION_ID,
            firebaseApplicationId = app.options.applicationId,
            usesEmulators = BuildConfig.USE_FIREBASE_EMULATORS,
            usesAuthEmulator = BuildConfig.USE_FIREBASE_AUTH_EMULATOR,
            stagingDebugApproved = BuildConfig.APP_CHECK_STAGING_DEBUG_PROVIDER,
        )
        val result = gate.initialize(app, environment) { provider ->
            VariantAppCheckProvider.install(FirebaseAppCheck.getInstance(), provider)
        }
        // Fixed outcome only: never log SDK exceptions, attestation material or debug secrets.
        Log.i(TAG, "App Check initialization: ${result.name}")
    }
}
