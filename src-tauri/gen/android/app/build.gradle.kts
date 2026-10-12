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

// The push flavor docker/apk.sh builds (the project property anotherPush,
// free or gms, which it exports as ORG_GRADLE_PROJECT_anotherPush for the
// gradle that cargo tauri runs): only that one's variants exist then, so
// cargo-mobile2's assembleUniversal<Profile> builds it alone. Unset (the
// unit tests, an IDE) both are there.
val anotherPush = (findProperty("anotherPush") as? String)?.takeIf { it.isNotEmpty() }
// The Firebase project's client file, for the gms flavor only: copied here by
// docker/apk.sh from $ANOTHER_IM_GOOGLE_SERVICES and git-ignored. Not a
// secret, but the deployment's, so it is not committed.
val googleServices = file("google-services.json")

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
        resValues = true
    }
    // Two builds beside the ABI that cargo-mobile2's RustPlugin adds: `free`,
    // UnifiedPush and the "connected" service, with no Google code (what
    // F-Droid can ship), and `gms`, the same plus FCM where no distributor
    // is installed (src/gms: Fcm.kt, FcmService.kt; PushRoute.kt chooses).
    flavorDimensions += "push"
    productFlavors {
        create("free") {
            dimension = "push"
        }
        create("gms") {
            dimension = "push"
            // What the google-services plugin would write from the client
            // file, read here instead, so neither flavor needs the plugin:
            // FirebaseInitProvider starts Firebase from these strings.
            if (googleServices.exists()) {
                @Suppress("UNCHECKED_CAST")
                val json = groovy.json.JsonSlurper().parse(googleServices) as Map<String, Any?>
                val project = json["project_info"] as Map<String, Any?>
                val client = (json["client"] as List<Map<String, Any?>>).firstOrNull {
                    ((it["client_info"] as Map<String, Any?>)["android_client_info"] as Map<String, Any?>)["package_name"] == "im.another.messenger"
                } ?: throw GradleException("google-services.json has no client for im.another.messenger")
                val appId = (client["client_info"] as Map<String, Any?>)["mobilesdk_app_id"] as String
                val apiKey = ((client["api_key"] as List<Map<String, Any?>>).first())["current_key"] as String
                resValue("string", "google_app_id", appId)
                resValue("string", "google_api_key", apiKey)
                resValue("string", "gcm_defaultSenderId", project["project_number"] as String)
                resValue("string", "project_id", project["project_id"] as String)
                (project["storage_bucket"] as String?)?.let { resValue("string", "google_storage_bucket", it) }
            }
        }
    }
    // The JVM tests (src/test) run the pure parts -- the call coordinator,
    // the log export -- and touch android.* only for a class name; the stubs
    // answer defaults rather than throw.
    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

androidComponents {
    beforeVariants { variant ->
        val push = variant.productFlavors.firstOrNull { it.first == "push" }?.second
        if (anotherPush != null && push != anotherPush) variant.enable = false
    }
}

// cargo-mobile2 asks for assembleUniversal<Profile>, which a second flavor
// dimension renames to assembleUniversal<Push><Profile>: the old name, for
// the one flavor the build asked for.
if (anotherPush != null) {
    val push = anotherPush.replaceFirstChar { it.uppercase() }
    if (anotherPush == "gms" && !googleServices.exists()) {
        throw GradleException("the gms build needs app/google-services.json (docker/apk.sh copies \$ANOTHER_IM_GOOGLE_SERVICES there)")
    }
    for (profile in listOf("Debug", "Release")) {
        tasks.register("assembleUniversal$profile") { dependsOn("assembleUniversal$push$profile") }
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
    // FCM, in the gms build alone (Fcm.kt, FcmService.kt); the free build
    // has no Google code, which docker/apk.sh checks in its dex.
    "gmsImplementation"("com.google.firebase:firebase-messaging:26.0.0")
    testImplementation("junit:junit:4.13.2")
    // android.jar's org.json is stubs; CallEvent's parsing wants the real one under test (NativeCallsTest).
    testImplementation("org.json:json:20240303")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = "tauri.build.gradle.kts")