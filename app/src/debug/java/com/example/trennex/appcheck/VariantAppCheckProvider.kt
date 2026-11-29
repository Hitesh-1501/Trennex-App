package com.example.trennex.appcheck

import com.google.firebase.appcheck.FirebaseAppCheck

/** No live App Check provider is available in the ordinary debug build. */
internal object VariantAppCheckProvider {
    fun install(@Suppress("UNUSED_PARAMETER") appCheck: FirebaseAppCheck,
                @Suppress("UNUSED_PARAMETER") provider: AppCheckProvider): Nothing =
        error("App Check provider unavailable in debug")
}
