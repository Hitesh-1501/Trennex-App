package com.example.trennex.appcheck

import org.junit.Assert.assertEquals
import org.junit.Test

class AppCheckPolicyTest {
    private fun staging() = AppCheckEnvironment(
        buildType = "staging", projectId = "trennex-staging-ebbeb",
        packageName = "com.example.trennex", firebaseApplicationId = "1:123456789:android:abcdef01",
        usesEmulators = false, usesAuthEmulator = false, stagingDebugApproved = false,
    )

    @Test fun realStagingUsesPlayIntegrity() {
        assertEquals(AppCheckProvider.PLAY_INTEGRITY, AppCheckPolicy.select(staging()))
    }

    @Test fun freshC7StagingIsIsolatedAndNeverUsesDebugOrEmulators() {
        val fresh = staging().copy(buildType = "c7Staging",
            projectId = "trennex-c7-staging",
            packageName = "com.example.trennex.c7staging")
        assertEquals(AppCheckProvider.PLAY_INTEGRITY, AppCheckPolicy.select(fresh))
        assertEquals(AppCheckProvider.PLAY_INTEGRITY,
            AppCheckPolicy.select(fresh.copy(stagingDebugApproved = true)))
        assertEquals(AppCheckProvider.NONE,
            AppCheckPolicy.select(fresh.copy(projectId = "trennex-staging-ebbeb")))
        assertEquals(AppCheckProvider.NONE,
            AppCheckPolicy.select(fresh.copy(packageName = "com.example.trennex")))
        assertEquals(AppCheckProvider.NONE,
            AppCheckPolicy.select(fresh.copy(usesEmulators = true)))
    }

    @Test fun localAndCiDemoNeverAttestToLiveFirebase() {
        assertEquals(AppCheckProvider.NONE, AppCheckPolicy.select(staging().copy(
            projectId = "demo-trennex", usesEmulators = true)))
        assertEquals(AppCheckProvider.NONE, AppCheckPolicy.select(staging().copy(
            projectId = "demo-trennex")))
        assertEquals(AppCheckProvider.NONE, AppCheckPolicy.select(staging().copy(
            usesEmulators = true, stagingDebugApproved = true)))
        assertEquals(AppCheckProvider.NONE, AppCheckPolicy.select(staging().copy(
            usesAuthEmulator = true)))
    }

    @Test fun debugRequiresExplicitStagingOptInWithoutFallback() {
        assertEquals(AppCheckProvider.DEBUG, AppCheckPolicy.select(staging().copy(
            stagingDebugApproved = true)))
        assertEquals(AppCheckProvider.PLAY_INTEGRITY, AppCheckPolicy.select(staging()))
    }

    @Test fun releaseAndProductionCannotSelectAnyProvider() {
        for (build in listOf("release", "debug")) {
            assertEquals(AppCheckProvider.NONE, AppCheckPolicy.select(staging().copy(
                buildType = build, stagingDebugApproved = true)))
        }
        assertEquals(AppCheckProvider.NONE, AppCheckPolicy.select(staging().copy(
            projectId = "trennex-ebbeb", stagingDebugApproved = true)))
    }

    @Test fun missingOrUnexpectedConfigurationNeverSelectsAProvider() {
        val cases = listOf(
            staging().copy(projectId = null), staging().copy(projectId = "other"),
            staging().copy(packageName = "other.package"),
            staging().copy(firebaseApplicationId = null),
            staging().copy(firebaseApplicationId = "invalid"),
        )
        cases.forEach { assertEquals(AppCheckProvider.NONE, AppCheckPolicy.select(it)) }
    }

    @Test fun initializationIsOncePerAppAndSanitizesFailure() {
        val gate = AppCheckInitializationGate()
        val installed = mutableListOf<AppCheckProvider>()
        val environment = staging()
        val app = Any()
        assertEquals(AppCheckInitializationResult.INSTALLED,
            gate.initialize(app, environment) { installed += it })
        assertEquals(AppCheckInitializationResult.ALREADY_ATTEMPTED,
            gate.initialize(app, environment) { installed += it })
        assertEquals(listOf(AppCheckProvider.PLAY_INTEGRITY), installed)
        assertEquals(AppCheckInitializationResult.INSTALLED,
            gate.initialize(Any(), environment) { installed += it })
        assertEquals(AppCheckInitializationResult.SKIPPED,
            gate.initialize(Any(), environment.copy(projectId = "demo-trennex")) { installed += it })

        var attempts = 0
        val failing = AppCheckInitializationGate()
        assertEquals(AppCheckInitializationResult.FAILED,
            failing.initialize(app, environment) { provider ->
                assertEquals(AppCheckProvider.PLAY_INTEGRITY, provider)
                attempts++
                throw IllegalStateException("secret-debug-token-and-phone-should-never-escape")
            })
        assertEquals(AppCheckInitializationResult.ALREADY_ATTEMPTED,
            failing.initialize(app, environment) { attempts++ })
        assertEquals(1, attempts)
    }
}
