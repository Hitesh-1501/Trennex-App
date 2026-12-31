package com.example.trennex

import android.app.Application
import android.util.Log
import com.example.trennex.analytics.AppAnalytics
import com.example.trennex.crash.AppCrash
import com.example.trennex.appcheck.AppCheckRuntime
import com.example.trennex.data.local.AccountScope
import com.example.trennex.utils.cart.CartStore
import com.example.trennex.utils.wishlist.CollectionStore
import com.example.trennex.utils.wishlist.WishListStore

import com.example.trennex.R
import com.google.android.libraries.places.api.Places
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.FirebaseApp
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreSettings
import com.google.firebase.firestore.MemoryCacheSettings
import com.google.firebase.functions.FirebaseFunctions
import com.google.firebase.storage.FirebaseStorage

class TrenNexApp: Application(){
    override fun onCreate() {
        super.onCreate()
        if (BuildConfig.BUILD_TYPE == "c7Staging") {
            val selected = FirebaseApp.initializeApp(this)
                ?: error("C7 staging Firebase configuration is unavailable")
            check(selected.options.projectId == "trennex-c7-staging"
                && BuildConfig.APPLICATION_ID == "com.example.trennex.c7staging"
                && !BuildConfig.USE_FIREBASE_EMULATORS
                && !BuildConfig.USE_FIREBASE_AUTH_EMULATOR) {
                "C7 staging Firebase project or application identity mismatch"
            }
        }
        AppCheckRuntime.initialize(this)
        configureFirebaseEmulators()
        AppAnalytics.initialize(this)
        AppCrash.initialize(this)
        AccountScope.initialize()
        CartStore.initialize(this)
        WishListStore.initialize(this)
        CollectionStore.initialize(this)
        
        val apiKey = getString(R.string.MAP_API_KEY)
        if (apiKey.isNotBlank()) {
            Places.initialize(this, apiKey)
        }
    }
    private fun configureFirebaseEmulators() {
        if (!BuildConfig.USE_FIREBASE_EMULATORS) return

        val host = BuildConfig.FIREBASE_EMULATOR_HOST
        val firestore = FirebaseFirestore.getInstance()
        firestore.firestoreSettings = FirebaseFirestoreSettings.Builder()
            .setLocalCacheSettings(MemoryCacheSettings.newBuilder().build())
            .build()
        firestore.useEmulator(host, FIRESTORE_EMULATOR_PORT)
        FirebaseStorage.getInstance().useEmulator(host, STORAGE_EMULATOR_PORT)
        FirebaseFunctions.getInstance(FUNCTIONS_REGION)
            .useEmulator(host, FUNCTIONS_EMULATOR_PORT)

        if (BuildConfig.USE_FIREBASE_AUTH_EMULATOR) {
            FirebaseAuth.getInstance().useEmulator(host, AUTH_EMULATOR_PORT)
        }

        Log.i(
            TAG,
            "Firebase debug emulators enabled at $host " +
                "(Auth emulator: ${BuildConfig.USE_FIREBASE_AUTH_EMULATOR})"
        )
    }

    private companion object {
        const val TAG = "TrenNexApp"
        const val AUTH_EMULATOR_PORT = 9099
        const val FIRESTORE_EMULATOR_PORT = 8080
        const val STORAGE_EMULATOR_PORT = 9199
        const val FUNCTIONS_EMULATOR_PORT = 5001
        const val FUNCTIONS_REGION = "asia-south1"
    }
}
