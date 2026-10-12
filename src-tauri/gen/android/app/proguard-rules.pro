# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# libwebrtc's Java side (libs/webrtc.jar) is reached from native code, not
# from Kotlin: libtackymedia_webrtc.so's JNI_OnLoad resolves org.jni_zero and
# org.webrtc classes by name (jni_zero::InitVM, then the audio and
# PeerConnection glue), and MainActivity finds ContextUtils by reflection.
# R8 sees no Java caller, so without these it removes the whole package and
# renames the rest, and the app aborts in onCreate with
# "JNI DETECTED ERROR IN APPLICATION: java_class == null".
-keep class org.webrtc.** { *; }
-keep class org.jni_zero.** { *; }
-keepattributes *Annotation*
# The jar references two generated JNI classes it does not carry
# (Dav1dDecoder$Natives, LoggingJni); with the package kept whole R8 would
# stop on them, and at run time nothing reaches them.
-dontwarn org.webrtc.**

# The page's bridge into the shell (MainActivity.ShellBridge): its methods
# are called by name from JavaScript, so R8 must keep them as written.
-keepclassmembers class im.another.messenger.MainActivity$ShellBridge {
    @android.webkit.JavascriptInterface <methods>;
}

# The native call surface's JNI class (NativeCalls.kt): Rust resolves the
# static onCallEvent by name and descriptor (native_calls.rs) and the two
# natives are bound by name, so the class, its INSTANCE and every member
# stay as written.
-keep class im.another.messenger.NativeCalls { *; }
-keepclassmembers class im.another.messenger.NativeCalls { *; }
