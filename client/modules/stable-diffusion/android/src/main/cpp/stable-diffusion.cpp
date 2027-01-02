#include <jni.h>
#include <string>
#include <fstream>
#include <android/log.h>

#define LOG_TAG "StableDiffusion"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

struct SDContext {
    std::string modelPath;
    bool initialized;
    SDContext() : initialized(false) {}
};

static SDContext* g_ctx = nullptr;

extern "C" {

JNIEXPORT jlong JNICALL
Java_com_vela_client_sd_StableDiffusionModule_initSD(
    JNIEnv* env, jobject thiz, jstring modelPath,
    jstring /*loraPath*/, jstring /*controlNetPath*/, jstring /*embedPath*/,
    jfloat /*guidanceScale*/, jint /*numSteps*/, jstring /*quantType*/, jboolean /*useVulkan*/) {
    if (g_ctx) {
        delete g_ctx;
        g_ctx = nullptr;
    }
    if (!modelPath) {
        LOGE("SD init failed: model path is null");
        return 0;
    }
    const char* path = env->GetStringUTFChars(modelPath, nullptr);
    std::string model_path(path ? path : "");
    env->ReleaseStringUTFChars(modelPath, path);
    if (model_path.empty()) {
        LOGE("SD init failed: model path is empty");
        return 0;
    }
    std::ifstream model_file(model_path, std::ios::binary);
    if (!model_file.good()) {
        LOGE("SD init failed: model file is not readable: %s", model_path.c_str());
        return 0;
    }
    g_ctx = new SDContext();
    g_ctx->modelPath = model_path;
    g_ctx->initialized = true;
    LOGI("SD model loaded: %s", g_ctx->modelPath.c_str());
    return reinterpret_cast<jlong>(g_ctx);
}

JNIEXPORT jboolean JNICALL
Java_com_vela_client_sd_StableDiffusionModule_txt2img(
    JNIEnv* env, jobject thiz, jlong ctx,
    jstring prompt, jstring negativePrompt, jfloat guidanceScale,
    jint width, jint height, jint steps, jint seed, jstring outputPath) {
    if (!ctx) return false;
    auto* context = reinterpret_cast<SDContext*>(ctx);
    if (!context->initialized) return false;
    LOGE("Native txt2img inference is not implemented in this build");
    return false;
}

JNIEXPORT void JNICALL
Java_com_vela_client_sd_StableDiffusionModule_cleanupSD(
    JNIEnv* env, jobject thiz, jlong ctx) {
    auto* context = reinterpret_cast<SDContext*>(ctx);
    if (context) {
        delete context;
        g_ctx = nullptr;
    }
}

}
