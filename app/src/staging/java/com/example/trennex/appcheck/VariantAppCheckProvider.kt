package com.example.trennex.appcheck

import com.google.firebase.appcheck.FirebaseAppCheck
import com.google.firebase.appcheck.debug.DebugAppCheckProviderFactory
import com.google.firebase.appcheck.playintegrity.PlayIntegrityAppCheckProviderFactory

/** Only staging compiles either provider. Debug use additionally needs a local build opt-in. */
internal object VariantAppCheckProvider {
    fun install(appCheck: FirebaseAppCheck, provider: AppCheckProvider) {
        when (provider) {
            AppCheckProvider.PLAY_INTEGRITY ->
                appCheck.installAppCheckProviderFactory(PlayIntegrityAppCheckProviderFactory.getInstance())
            AppCheckProvider.DEBUG ->
                appCheck.installAppCheckProviderFactory(DebugAppCheckProviderFactory.getInstance())
            AppCheckProvider.NONE -> error("No App Check provider selected")
        }
    }
}
