import java.util.Properties
import groovy.json.JsonSlurper

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.navigation.safeargs)
    alias(libs.plugins.kotlin.kapt)
    alias(libs.plugins.google.gms.google.services)
    alias(libs.plugins.firebase.crashlytics)
}

val localProperties = Properties().apply {
    val localPropertiesFile = rootProject.file("local.properties")
    if (localPropertiesFile.exists()) {
        localPropertiesFile.inputStream().use(::load)
    }
}

val mapsApiKey = localProperties.getProperty("MAPS_API_KEY")
    ?: System.getenv("MAPS_API_KEY")
    ?: ""

val firebaseEmulatorHost = localProperties.getProperty("FIREBASE_EMULATOR_HOST")
    ?: System.getenv("FIREBASE_EMULATOR_HOST_ANDROID")
    ?: "10.0.2.2"
val demoEmulatorHost = providers.gradleProperty("demoEmulatorHost").orNull ?: "10.0.2.2"
require(demoEmulatorHost == "10.0.2.2" || demoEmulatorHost == "127.0.0.1") {
    "Demo emulator host must be the Android emulator bridge or device loopback."
}

val useFirebaseAuthEmulator = localProperties.getProperty("USE_FIREBASE_AUTH_EMULATOR")
    ?.toBooleanStrictOrNull()
    ?: false

val useFirebaseEmulators = (providers.gradleProperty("useFirebaseEmulators").orNull
    ?: localProperties.getProperty("USE_FIREBASE_EMULATORS"))
    ?.toBooleanStrictOrNull()
    ?: false
val enableC6MarketingDemo = useFirebaseEmulators &&
    (providers.gradleProperty("enableC6Marketing").orNull?.toBooleanStrictOrNull() == true)
val stagingC6Property = providers.gradleProperty("enableC6MarketingStaging").orNull
val enableC6MarketingStaging = stagingC6Property?.toBooleanStrictOrNull() ?: false
require(stagingC6Property == null || stagingC6Property.toBooleanStrictOrNull() != null) {
    "enableC6MarketingStaging must be exactly true or false."
}
if (enableC6MarketingStaging) {
    require(!useFirebaseEmulators && !useFirebaseAuthEmulator) {
        "Staging C6 marketing cannot use Firebase emulators."
    }
    val stagingConfig = rootProject.file("app/src/staging/google-services.json")
    require(stagingConfig.isFile) { "Staging C6 marketing requires the private staging Firebase app config." }
    val config = JsonSlurper().parse(stagingConfig) as? Map<*, *>
    val projectId = (config?.get("project_info") as? Map<*, *>)?.get("project_id")
    val clients = config?.get("client") as? List<*>
    val correctApp = clients?.any { client ->
        val info = (client as? Map<*, *>)?.get("client_info") as? Map<*, *>
        val android = info?.get("android_client_info") as? Map<*, *>
        android?.get("package_name") == "com.example.trennex"
    } == true
    require(projectId == "trennex-staging-ebbeb" && correctApp) {
        "Staging C6 marketing requires the trennex-staging-ebbeb Android app config."
    }
}

// Explicit, local-only opt-in for a private staging debug APK. Never read from Firebase data.
val useStagingAppCheckDebug = localProperties.getProperty("APP_CHECK_STAGING_DEBUG_PROVIDER")
    ?.toBooleanStrictOrNull()
    ?: false

android {
    namespace = "com.example.trennex"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.example.trennex"
        minSdk = 29
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"

        resValue("string", "MAP_API_KEY", mapsApiKey)

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        debug {
            buildConfigField("boolean", "USE_OWN_CATALOG_ONLY", "false")
            buildConfigField("boolean", "USE_FIREBASE_EMULATORS", useFirebaseEmulators.toString())
            buildConfigField("boolean", "USE_FIREBASE_AUTH_EMULATOR", useFirebaseAuthEmulator.toString())
            buildConfigField("String", "FIREBASE_EMULATOR_HOST", "\"$firebaseEmulatorHost\"")
            buildConfigField("boolean", "APP_CHECK_STAGING_DEBUG_PROVIDER", "false")
            buildConfigField("boolean", "ENABLE_C6_MARKETING", enableC6MarketingDemo.toString())
        }
        create("staging") {
            initWith(getByName("debug"))
            buildConfigField("boolean", "USE_OWN_CATALOG_ONLY", "true")
            buildConfigField("boolean", "APP_CHECK_STAGING_DEBUG_PROVIDER", useStagingAppCheckDebug.toString())
            buildConfigField("boolean", "ENABLE_C6_MARKETING",
                (enableC6MarketingDemo || enableC6MarketingStaging).toString())
            matchingFallbacks += listOf("debug")
            versionNameSuffix = "-staging"
        }
        create("demo") {
            initWith(getByName("debug"))
            buildConfigField("boolean", "USE_FIREBASE_EMULATORS", "true")
            buildConfigField("boolean", "USE_FIREBASE_AUTH_EMULATOR", "true")
            buildConfigField("String", "FIREBASE_EMULATOR_HOST", "\"$demoEmulatorHost\"")
            buildConfigField("boolean", "APP_CHECK_STAGING_DEBUG_PROVIDER", "false")
            buildConfigField("boolean", "ENABLE_C6_MARKETING", "true")
            matchingFallbacks += listOf("debug")
            applicationIdSuffix = ".demo"
            versionNameSuffix = "-demo"
        }
        release {
            buildConfigField("boolean", "USE_OWN_CATALOG_ONLY", "false")
            isMinifyEnabled = false
            buildConfigField("boolean", "USE_FIREBASE_EMULATORS", "false")
            buildConfigField("boolean", "USE_FIREBASE_AUTH_EMULATOR", "false")
            buildConfigField("String", "FIREBASE_EMULATOR_HOST", "\"\"")
            buildConfigField("boolean", "APP_CHECK_STAGING_DEBUG_PROVIDER", "false")
            buildConfigField("boolean", "ENABLE_C6_MARKETING", "false")
            @Suppress("UnstableApiUsage")
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }
    testBuildType = "staging"
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    kotlinOptions {
        jvmTarget = "11"
    }
    @Suppress("UnstableApiUsage")
    buildFeatures {
        viewBinding = true
        buildConfig = true
    }
}

dependencies {

    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.appcompat)
    implementation(libs.material)
    implementation(libs.androidx.activity)
    implementation(libs.androidx.constraintlayout)
    implementation(libs.firebase.auth)
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.firestore)
    implementation(libs.firebase.functions)
    implementation(libs.firebase.analytics)
    implementation(libs.firebase.crashlytics)
    implementation(libs.firebase.storage)
    implementation(libs.firebase.appcheck)
    add("stagingImplementation", libs.firebase.appcheck.playintegrity)
    add("stagingImplementation", libs.firebase.appcheck.debug)
    testImplementation(libs.junit)
    androidTestImplementation(libs.androidx.junit)
    androidTestImplementation(libs.androidx.espresso.core)

    // Lifecycle
    implementation(libs.androidx.lifecycle.viewmodel)
    implementation(libs.androidx.lifecycle.runtime)

    // Fragment
    implementation(libs.androidx.fragment.ktx)

    // Navigation
    implementation(libs.androidx.navigation.fragment)
    implementation(libs.androidx.navigation.ui)

    // State
    implementation(libs.kotlinx.coroutines.core)
    implementation(libs.kotlinx.coroutines.android)

    // UI
    implementation(libs.androidx.swiperefreshlayout)
    implementation(libs.androidx.recyclerview)
    implementation(libs.curved.bottom.navigation)

    implementation(libs.retrofit)
    implementation(libs.converter.gson)
    implementation(libs.logging.interceptor)
    implementation(libs.glide)

    implementation(libs.androidx.room.runtime)
    implementation(libs.androidx.room.ktx)
    implementation(libs.androidx.work.runtime)
    kapt(libs.androidx.room.compiler)


    implementation(libs.play.services.auth.api.phone)
    implementation(libs.play.services.location)
    implementation(libs.play.services.maps)
    implementation(libs.places)
    implementation("com.google.mlkit:text-recognition:16.0.1")
    implementation("com.google.mlkit:image-labeling:17.0.9")

}
