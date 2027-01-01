package com.example.trennex.config

import com.example.trennex.BuildConfig

/** C7 order services are available only in the dedicated C7 build or local Firebase emulators. */
object OrderFeatureAvailability {
    val enabled: Boolean
        get() = supportsC7(BuildConfig.BUILD_TYPE, BuildConfig.USE_FIREBASE_EMULATORS)

    fun supportsC7(buildType: String, usesEmulators: Boolean): Boolean =
        buildType == "c7Staging" || usesEmulators
}
