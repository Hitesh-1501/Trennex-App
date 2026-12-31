package com.example.trennex.appcheck

enum class AppCheckProvider { NONE, PLAY_INTEGRITY, DEBUG }

data class AppCheckEnvironment(
    val buildType: String,
    val projectId: String?,
    val packageName: String,
    val firebaseApplicationId: String?,
    val usesEmulators: Boolean,
    val usesAuthEmulator: Boolean,
    val stagingDebugApproved: Boolean,
)

/** Build and actual Firebase configuration must agree. No remote flag can select a provider. */
object AppCheckPolicy {
    fun select(environment: AppCheckEnvironment): AppCheckProvider {
        val approvedStaging = environment.buildType == "staging"
            && environment.projectId == "trennex-staging-ebbeb"
            && environment.packageName == "com.example.trennex"
        val approvedC7 = environment.buildType == "c7Staging"
            && environment.projectId == "trennex-c7-staging"
            && environment.packageName == "com.example.trennex.c7staging"
        if ((!approvedStaging && !approvedC7)
            || !environment.firebaseApplicationId.orEmpty()
                .matches(Regex("1:[0-9]+:android:[A-Za-z0-9]+"))
            || environment.usesEmulators || environment.usesAuthEmulator
        ) return AppCheckProvider.NONE

        return if (approvedStaging && environment.stagingDebugApproved) AppCheckProvider.DEBUG
            else AppCheckProvider.PLAY_INTEGRITY
    }
}

enum class AppCheckInitializationResult { SKIPPED, INSTALLED, ALREADY_ATTEMPTED, FAILED }

/** No token fetch, retry loop or exception text escapes initialization. */
class AppCheckInitializationGate {
    private val attemptedApps = java.util.Collections.newSetFromMap(
        java.util.IdentityHashMap<Any, Boolean>())

    @Synchronized
    fun initialize(
        firebaseApp: Any,
        environment: AppCheckEnvironment,
        install: (AppCheckProvider) -> Unit,
    ): AppCheckInitializationResult {
        val provider = AppCheckPolicy.select(environment)
        if (provider == AppCheckProvider.NONE) {
            return AppCheckInitializationResult.SKIPPED
        }
        if (!attemptedApps.add(firebaseApp)) return AppCheckInitializationResult.ALREADY_ATTEMPTED
        return try {
            install(provider)
            AppCheckInitializationResult.INSTALLED
        } catch (_: Exception) {
            AppCheckInitializationResult.FAILED
        } catch (_: LinkageError) {
            AppCheckInitializationResult.FAILED
        }
    }
}
