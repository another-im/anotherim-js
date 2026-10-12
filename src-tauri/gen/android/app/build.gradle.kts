import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 36
    // Named, because the Android Gradle plugin's default (35.0.0) is not in
    // the build image, whose read-only SDK it would then try to write.
    buildToolsVersion = "36.0.0"
    namespace = "im.another.messenger"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "im.another.messenger"
        minSdk = 30
        targetSdk = 36
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            isMinifyEnabled = true
            proguardFiles(
                *fileTree(".") { include("**/*.pro") }
                    .plus(getDefaultProguardFile("proguard-android-optimize.txt"))
                    .toList().toTypedArray()
            )
        }
    }
    kotlinOptions {
        jvmTarget = "1.8"
    }
    buildFeatures {
        buildConfig = true
    }
    // The JVM tests (src/test) run the pure parts -- the call coordinator,
    // the log export -- and touch android.* only for a class name; the stubs
    // answer defaults rather than throw.
    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    // libwebrtc's Java classes, beside libtackymedia_webrtc.so in jniLibs; both
    // are staged from build/backend/root/dist by docker/apk.sh (`make
    // webrtc-android`, the backend's platforms/webrtc.mk, makes them).
    implementation(files("libs/webrtc.jar"))
    // The UnifiedPush connector: the distributor registration and the RFC 8291
    // keys for the app's push (PushServiceImpl.kt, ROBOTS §10.146).
    implementation("org.unifiedpush.android:connector:3.3.5")
    // The expedited job a push starts while no activity is up: the backend
    // connects headless and posts the real notices (PushConnectWorker.kt).
    implementation("androidx.work:work-runtime:2.10.1")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    testImplementation("junit:junit:4.13.2")
    // android.jar's org.json is stubs; CallEvent's parsing wants the real one under test (NativeCallsTest).
    testImplementation("org.json:json:20240303")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = "tauri.build.gradle.kts")