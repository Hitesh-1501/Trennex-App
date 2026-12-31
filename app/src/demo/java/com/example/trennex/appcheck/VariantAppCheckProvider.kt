package com.example.trennex.appcheck

import com.google.firebase.appcheck.FirebaseAppCheck

/** The isolated demo build never installs a live App Check provider. */
internal object VariantAppCheckProvider {
    fun install(@Suppress("UNUSED_PARAMETER") appCheck: FirebaseAppCheck,
                @Suppress("UNUSED_PARAMETER") provider: AppCheckProvider): Nothing =
        error("Live App Check provider unavailable in demo")
}
