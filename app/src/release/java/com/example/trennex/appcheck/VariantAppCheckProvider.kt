package com.example.trennex.appcheck

import com.google.firebase.appcheck.FirebaseAppCheck

/** Production App Check is deliberately not activated by this milestone. */
internal object VariantAppCheckProvider {
    fun install(@Suppress("UNUSED_PARAMETER") appCheck: FirebaseAppCheck,
                @Suppress("UNUSED_PARAMETER") provider: AppCheckProvider): Nothing =
        error("App Check provider unavailable in release")
}
