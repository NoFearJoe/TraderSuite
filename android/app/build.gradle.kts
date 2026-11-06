import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

// Release signing comes from android/keystore.properties (git-ignored): storeFile, storePassword,
// keyAlias, keyPassword. Without it a release builds unsigned, unless -PdebugSignRelease asks for the
// debug key, which is how a release is tried on an emulator.
val keystoreProperties = rootProject.file("keystore.properties").takeIf { it.exists() }?.let { file ->
    Properties().apply { file.inputStream().use(::load) }
}

android {
    namespace = "com.mesterra.tradersuite"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.mesterra.tradersuite"
        // java.time and the rest of the JDK surface Core uses are native from 26.
        minSdk = 26
        targetSdk = 37
        versionCode = 2
        versionName = "1.0"
        // Only the store-screenshot capture (src/androidTest, run by scripts/screenshots.sh).
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    // Where the app is distributed decides what it sells. Google Play sells the subscription; RuStore
    // gives everything away (no legal entity to take payments there) and carries no billing code at all.
    flavorDimensions += "store"
    productFlavors {
        create("play") { dimension = "store" }
        create("rustore") { dimension = "store" }
    }

    signingConfigs {
        keystoreProperties?.let { keystore ->
            create("release") {
                storeFile = rootProject.file(keystore.getProperty("storeFile"))
                storePassword = keystore.getProperty("storePassword")
                keyAlias = keystore.getProperty("keyAlias")
                keyPassword = keystore.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = when {
                keystoreProperties != null -> signingConfigs.getByName("release")
                providers.gradleProperty("debugSignRelease").isPresent -> signingConfigs.getByName("debug")
                else -> null
            }
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation(project(":features"))
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.material3)
    implementation(libs.compose.ui.tooling.preview)
    debugImplementation(libs.compose.ui.tooling)
    "playImplementation"(libs.billing)
    // Both stores report to AppMetrica, like iOS. The privacy policy lists what is sent.
    implementation(libs.appmetrica)
    // Billing pulls an ancient Fragment, too old for the activity-result API the notification prompt uses.
    implementation(libs.androidx.fragment)

    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.compose.ui.test.junit4)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.ext.junit)
    // Compose's test rule drags in espresso 3.5, which can't inject input on current Android.
    androidTestImplementation(libs.espresso.core)
    debugImplementation(libs.compose.ui.test.manifest)
}
