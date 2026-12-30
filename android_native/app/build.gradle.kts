plugins {
    id("com.android.application")
    kotlin("android")
    kotlin("plugin.compose")
    kotlin("plugin.serialization")
    id("com.google.devtools.ksp")
}

val studyAssets = tasks.register<Copy>("collectStudyAssets") {
    from(rootProject.file("../qt_desktop/assets/words.tsv"))
    from(rootProject.file("../web")) { include("collocations.json", "exam-freq.json", "video-guides.json", "writing-guide.json", "writing-tasks.json", "listening-manifest.json", "dicts-catalog.json", "plugins-registry.json") }
    from(rootProject.file("../frontend/src")) { include("cet4ListeningCues.json", "cet6ListeningCues.json") }
    into(layout.buildDirectory.dir("generated/studyAssets"))
}

android {
    namespace = "io.github.dkvkvk.verbafolio"
    compileSdk = 36
    defaultConfig {
        applicationId = namespace
        minSdk = 26
        targetSdk = 36
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        // Keep repeated CI builds of the same version installable in order.
        versionCode = 50002 + providers.environmentVariable("VERBA_ANDROID_BUILD_NUMBER")
            .map { it.toInt() }.getOrElse(0)
        versionName = "5.0.2"
    }
    buildTypes.getByName("release") {
        ndk.abiFilters += setOf("arm64-v8a", "x86_64")
        isMinifyEnabled = true
        isShrinkResources = true
        proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
    }
    val signingValues = listOf("ANDROID_KEYSTORE_PATH", "ANDROID_KEYSTORE_PASSWORD",
        "ANDROID_KEYSTORE_ALIAS", "ANDROID_KEYSTORE_KEY_PASSWORD").map { providers.environmentVariable(it).orNull }
    if (signingValues.all { !it.isNullOrBlank() }) {
        signingConfigs.create("production") {
            storeFile = file(signingValues[0]!!)
            storePassword = signingValues[1]
            keyAlias = signingValues[2]
            keyPassword = signingValues[3]
        }
        buildTypes.getByName("release") { signingConfig = signingConfigs.getByName("production") }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    testOptions.unitTests {
        isIncludeAndroidResources = true
        all {
            it.maxHeapSize = "3g"
            it.systemProperty("robolectric.dependency.repo.url", "https://repo.maven.apache.org/maven2")
        }
    }
    sourceSets.getByName("main").assets.srcDir(layout.buildDirectory.dir("generated/studyAssets"))
}

tasks.named("preBuild").configure { dependsOn(studyAssets) }

kotlin { jvmToolchain(17) }

dependencies {
    // Keep the tested dependency versions, including during transitive version resolution.
    // Activity 1.11 and Media3 1.10 need API 36. Compose UI 1.12, Adaptive 1.3 and
    // Lifecycle 2.11 need API 37 and AGP 9.1.
    fun pinned(module: String, release: String) = create(module) {
        version { strictly(release) }
        because("Keep the tested version during transitive dependency resolution")
    }
    implementation(platform(pinned("androidx.compose:compose-bom", "2026.06.01")))
    implementation(pinned("androidx.activity:activity-compose", "1.10.1"))
    implementation("androidx.compose.material3:material3")
    implementation(pinned("androidx.compose.material3.adaptive:adaptive", "1.2.0"))
    implementation("androidx.compose.material:material-icons-core")
    implementation(pinned("androidx.lifecycle:lifecycle-viewmodel-compose", "2.10.0"))
    implementation(pinned("androidx.lifecycle:lifecycle-runtime-compose", "2.10.0"))
    implementation("androidx.room:room-runtime:2.8.5")
    implementation("androidx.room:room-ktx:2.8.5")
    ksp("androidx.room:room-compiler:2.8.5")
    implementation(pinned("androidx.media3:media3-exoplayer", "1.9.3"))
    implementation(pinned("androidx.media3:media3-session", "1.9.3"))
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.8.1")
    implementation("androidx.work:work-runtime-ktx:2.12.0")
    testImplementation("androidx.work:work-testing:2.12.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation(platform(pinned("androidx.compose:compose-bom", "2026.06.01")))
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    testImplementation("junit:junit:4.13.2")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    testImplementation("org.robolectric:robolectric:4.14.1")
    testImplementation("androidx.compose.ui:ui-test-junit4")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}
