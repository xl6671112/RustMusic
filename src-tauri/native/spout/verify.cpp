#include "SpoutDX.h"
#include <wrl/client.h>
#include <array>
#include <set>
#include <stdexcept>
#include <vector>
#include <fstream>

using Microsoft::WRL::ComPtr;
extern "C" void* rustmusic_spout_create(ID3D11Device*, const char*) noexcept;
extern "C" bool rustmusic_spout_send(void*, ID3D11Texture2D*) noexcept;
extern "C" void rustmusic_spout_destroy(void*) noexcept;

static void require(bool condition, const char* message) {
    if (!condition) throw std::runtime_error(message);
}

static ComPtr<ID3D11Texture2D> texture(ID3D11Device* device, UINT width, UINT height,
                                     std::array<unsigned char, 4> rgba) {
    D3D11_TEXTURE2D_DESC description{};
    description.Width = width;
    description.Height = height;
    description.MipLevels = 1;
    description.ArraySize = 1;
    description.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
    description.SampleDesc.Count = 1;
    description.Usage = D3D11_USAGE_DEFAULT;
    std::vector<unsigned char> pixels(width * height * 4);
    for (size_t i = 0; i < pixels.size(); ++i) pixels[i] = rgba[i % 4];
    D3D11_SUBRESOURCE_DATA data{pixels.data(), width * 4, 0};
    ComPtr<ID3D11Texture2D> result;
    require(SUCCEEDED(device->CreateTexture2D(&description, &data, &result)), "Create test texture");
    return result;
}

static void receive_and_check(spoutDX& receiver, void* sender, ID3D11Texture2D* sent,
                              UINT width, UINT height, std::array<unsigned char, 4> rgba) {
    for (int attempt = 0; attempt < 50; ++attempt) {
        require(rustmusic_spout_send(sender, sent), "Send test texture");
        const bool connected = receiver.ReceiveTexture();
        const bool updated = receiver.IsUpdated();
        if (!connected || updated || !receiver.IsFrameNew() || !receiver.GetSenderTexture()) { Sleep(10); continue; }
        require(receiver.GetSenderWidth() == width && receiver.GetSenderHeight() == height,
                "Receiver size does not match canvas");
        auto received_texture = receiver.GetSenderTexture();
        D3D11_TEXTURE2D_DESC description{};
        received_texture->GetDesc(&description);
        require(description.Format == DXGI_FORMAT_R8G8B8A8_UNORM, "Unexpected channel order");
        description.Usage = D3D11_USAGE_STAGING;
        description.BindFlags = 0;
        description.MiscFlags = 0;
        description.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
        ComPtr<ID3D11Texture2D> staging;
        require(SUCCEEDED(receiver.GetDX11Device()->CreateTexture2D(&description, nullptr, &staging)),
                "Create verification readback texture");
        auto context = receiver.GetDX11Context();
        context->CopyResource(staging.Get(), received_texture);
        D3D11_MAPPED_SUBRESOURCE mapped{};
        require(SUCCEEDED(context->Map(staging.Get(), 0, D3D11_MAP_READ, 0, &mapped)), "Read received pixels");
        bool matches = true;
        for (UINT y = 0; y < height; ++y) {
            const auto row = static_cast<unsigned char*>(mapped.pData) + y * mapped.RowPitch;
            for (UINT x = 0; x < width * 4; ++x) matches = matches && row[x] == rgba[x % 4];
        }
        context->Unmap(staging.Get(), 0);
        // Separate GPU devices can complete a shared copy a frame later.
        if (matches) return;
        Sleep(10);
    }
    require(false, "Receiver did not produce the expected colors and alpha within 50 frames");
}

static void check_completed_frames(ID3D11Device* device, ID3D11DeviceContext* context,
                                   void* sender, spoutDX& receiver, const char* name) {
    spoutSenderNames names;
    UINT width = 0, height = 0;
    HANDLE handle = nullptr;
    DWORD format = 0;
    require(names.GetSenderInfo(name, width, height, handle, format), "Find coherence sender");
    ComPtr<ID3D11Texture2D> shared;
    require(SUCCEEDED(receiver.GetDX11Device()->OpenSharedResource(handle, IID_PPV_ARGS(&shared))),
            "Open coherence shared texture on another device");
    D3D11_TEXTURE2D_DESC desc{};
    shared->GetDesc(&desc);
    desc.Usage = D3D11_USAGE_STAGING;
    desc.BindFlags = desc.MiscFlags = 0;
    desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    ComPtr<ID3D11Texture2D> staging;
    require(SUCCEEDED(receiver.GetDX11Device()->CreateTexture2D(&desc, nullptr, &staging)),
            "Create coherence readback");
    spoutFrameCount sync;
    require(sync.CreateAccessMutex(name), "Open coherence receiver mutex");
    auto source = texture(device, width, height, {0, 0, 0, 0});
    D3D11_QUERY_DESC query_desc{D3D11_QUERY_EVENT, 0};
    ComPtr<ID3D11Query> source_ready;
    require(SUCCEEDED(device->CreateQuery(&query_desc, &source_ready)), "Create completion probe");
    std::vector<unsigned char> pixels(width * height * 4);
    for (UINT frame = 0; frame < 64; ++frame) {
        for (UINT y = 0; y < height; ++y) {
            for (UINT x = 0; x < width; ++x) {
                const UINT i = (y * width + x) * 4;
                const auto phase = static_cast<unsigned char>((x / 7 + y / 5 + frame) % 2 ? 255 : 0);
                pixels[i] = phase;
                pixels[i + 1] = static_cast<unsigned char>(frame * 3);
                pixels[i + 2] = static_cast<unsigned char>(255 - phase);
                pixels[i + 3] = static_cast<unsigned char>(x % 256);
            }
        }
        context->UpdateSubresource(source.Get(), 0, nullptr, pixels.data(), width * 4, 0);
        context->End(source_ready.Get());
        require(rustmusic_spout_send(sender, source.Get()), "Publish coherent dynamic frame");
        require(context->GetData(source_ready.Get(), nullptr, 0, D3D11_ASYNC_GETDATA_DONOTFLUSH) == S_OK,
                "Sender published before its source rendering completed on the GPU");
        require(sync.CheckTextureAccess(shared.Get()), "Acquire completed frame");
        auto receiving = receiver.GetDX11Context();
        receiving->CopyResource(staging.Get(), shared.Get());
        D3D11_MAPPED_SUBRESOURCE mapped{};
        const auto result = receiving->Map(staging.Get(), 0, D3D11_MAP_READ, 0, &mapped);
        bool matches = SUCCEEDED(result);
        if (matches) {
            for (UINT y = 0; y < height; ++y) {
                matches = matches && memcmp(static_cast<unsigned char*>(mapped.pData) + y * mapped.RowPitch,
                        pixels.data() + y * width * 4, width * 4) == 0;
            }
            receiving->Unmap(staging.Get(), 0);
        }
        sync.AllowTextureAccess(shared.Get());
        require(matches, "Published frame contains stale pixels, mixed frames or altered alpha");
    }
}

static int check_webview(const char* name, int seconds, bool fixture, bool cached = false, bool animated = true) {
    DisableSpoutLog();
    spoutDX receiver;
    require(receiver.OpenDirectX11(), "Open external receiver");
    receiver.SetReceiverName(name);
    std::set<unsigned long long> hashes;
    std::set<std::pair<UINT, UINT>> sizes;
    long first_frame = -1;
    long last_frame = -1;
    UINT samples = 0;
    UINT advancing_frames = 0;
    UINT visible_samples = 0;
    UINT missing_samples = 0;
    UINT counter_resets = 0;
    UINT shared_handle_changes = 0;
    UINT white_canvas_samples = 0;
    UINT dark_canvas_samples = 0;
    HANDLE first_handle = nullptr;
    ComPtr<ID3D11Texture2D> cached_texture;
    spoutFrameCount cached_sync;
    std::set<unsigned long long> tail_hashes;
    spoutSenderNames names;
    const char* frame_path = getenv("RUSTMUSIC_SPOUT_TEST_FRAME");
    std::array<std::array<unsigned char, 4>, 4> colors{};
    const auto deadline = GetTickCount64() + static_cast<ULONGLONG>(seconds) * 1000;
    while (GetTickCount64() < deadline) {
        if (!names.FindSenderName(name)) ++missing_samples;
        bool connected = true;
        if (!cached || !cached_texture) {
            connected = receiver.ReceiveTexture();
            receiver.IsUpdated();
            if (cached && connected && receiver.GetSenderTexture()) {
                first_handle = receiver.GetSenderHandle();
                require(SUCCEEDED(receiver.GetDX11Device()->OpenSharedResource(first_handle,
                        IID_PPV_ARGS(&cached_texture))), "Open persistent receiver texture");
                require(cached_sync.CreateAccessMutex(name), "Open persistent receiver mutex");
                cached_sync.EnableFrameCount(name);
            }
        }
        unsigned int width = 0, height = 0;
        HANDLE handle = nullptr;
        DWORD format = 0;
        if (names.GetSenderInfo(name, width, height, handle, format)) {
            if (!first_handle) first_handle = handle;
            if (HandleToULong(handle) != HandleToULong(first_handle)) ++shared_handle_changes;
        }
        auto received = cached ? cached_texture.Get() : receiver.GetSenderTexture();
        if (!connected || !received) { Sleep(20); continue; }
        D3D11_TEXTURE2D_DESC description{};
        received->GetDesc(&description);
        require(description.Format == DXGI_FORMAT_R8G8B8A8_UNORM, "External channel order");
        sizes.emplace(description.Width, description.Height);
        description.Usage = D3D11_USAGE_STAGING;
        description.BindFlags = 0;
        description.MiscFlags = 0;
        description.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
        ComPtr<ID3D11Texture2D> staging;
        require(SUCCEEDED(receiver.GetDX11Device()->CreateTexture2D(&description, nullptr, &staging)),
                "Create external verification readback");
        auto context = receiver.GetDX11Context();
        if (cached && !cached_sync.CheckTextureAccess(received)) { Sleep(20); continue; }
        context->CopyResource(staging.Get(), received);
        if (cached) {
            context->Flush();
            cached_sync.GetNewFrame();
            cached_sync.AllowTextureAccess(received);
        }
        D3D11_MAPPED_SUBRESOURCE mapped{};
        require(SUCCEEDED(context->Map(staging.Get(), 0, D3D11_MAP_READ, 0, &mapped)), "Read external frame");
        unsigned long long hash = 14695981039346656037ULL;
        bool visible = false;
        UINT scanned_pixels = 0, white_pixels = 0, dark_pixels = 0;
        for (UINT y = 0; y < description.Height; y += 2) {
            const auto row = static_cast<unsigned char*>(mapped.pData) + y * mapped.RowPitch;
            for (UINT x = 0; x < description.Width * 4; x += 4) {
                visible = visible || row[x + 3] > 0;
                ++scanned_pixels;
                if (row[x] >= 245 && row[x + 1] >= 245 && row[x + 2] >= 245 && row[x + 3] >= 245) ++white_pixels;
                if (row[x] < 32 && row[x + 1] < 32 && row[x + 2] < 32 && row[x + 3] >= 32) ++dark_pixels;
                for (UINT c = 0; c < 4; ++c) { hash ^= row[x + c]; hash *= 1099511628211ULL; }
            }
        }
        hashes.insert(hash);
        if (white_pixels > scanned_pixels * 9 / 10) ++white_canvas_samples;
        if (dark_pixels > scanned_pixels * 9 / 10) ++dark_canvas_samples;
        if (GetTickCount64() + 3000 >= deadline) tail_hashes.insert(hash);
        if (visible) ++visible_samples;
        if (frame_path) {
            std::ofstream file(frame_path, std::ios::binary);
            for (UINT y = 0; y < description.Height; ++y) {
                file.write(static_cast<const char*>(mapped.pData) + y * mapped.RowPitch, description.Width * 4);
            }
        }
        if (description.Width > 180 && description.Height > 60) {
            const std::array<UINT, 4> xs{5, 40, 100, 160};
            const std::array<UINT, 4> ys{5, 40, 40, 40};
            for (UINT i = 0; i < 4; ++i) {
                const auto pixel = static_cast<unsigned char*>(mapped.pData) + ys[i] * mapped.RowPitch + xs[i] * 4;
                for (UINT c = 0; c < 4; ++c) colors[i][c] = pixel[c];
            }
        }
        context->Unmap(staging.Get(), 0);
        const auto next_frame = cached ? cached_sync.GetSenderFrame() : receiver.GetSenderFrame();
        if (last_frame >= 0 && next_frame != last_frame) ++advancing_frames;
        if (last_frame >= 0 && next_frame < last_frame) ++counter_resets;
        last_frame = next_frame;
        if (first_frame < 0) first_frame = last_frame;
        ++samples;
        Sleep(45);
    }
    printf("{\"samples\":%u,\"firstFrame\":%ld,\"lastFrame\":%ld,\"advancingFrames\":%u,\"visibleSamples\":%u,\"missingSamples\":%u,\"counterResets\":%u,\"distinctImages\":%zu,\"tailDistinctImages\":%zu,\"sharedHandleChanges\":%u,\"cachedReceiver\":%s,\"sizes\":[",
           samples, first_frame, last_frame, advancing_frames, visible_samples, missing_samples, counter_resets, hashes.size(), tail_hashes.size(), shared_handle_changes, cached ? "true" : "false");
    bool separator = false;
    for (auto size : sizes) {
        printf("%s[%u,%u]", separator ? "," : "", size.first, size.second);
        separator = true;
    }
    printf("],\"whiteCanvasSamples\":%u,\"darkCanvasSamples\":%u,\"rgba\":[", white_canvas_samples, dark_canvas_samples);
    for (size_t i = 0; i < colors.size(); ++i) {
        const auto c = colors[i];
        printf("%s[%u,%u,%u,%u]", i ? "," : "", c[0], c[1], c[2], c[3]);
    }
    printf("]}\n");
    require(samples > 1 && (!animated || advancing_frames > 0), "External Spout frames are not advancing");
    require(visible_samples > 0, "External Spout image remained fully transparent");
    if (!fixture) return 0;
    require(hashes.size() > 1, "External lyric animation did not change");
    const std::array<std::array<unsigned char, 4>, 4> expected{{{0, 0, 0, 0}, {255, 255, 255, 255}, {50, 220, 100, 115}, {224, 64, 224, 89}}};
    for (UINT i = 0; i < 4; ++i) {
        for (UINT c = 0; c < 4; ++c) {
            require(abs(static_cast<int>(colors[i][c]) - expected[i][c]) <= 3,
                    "External transparent/white/translucent/glow pixel mismatch");
        }
    }
    return 0;
}

int main(int argc, char** argv) {
    try {
        if (argc >= 3 && strcmp(argv[1], "--sender-exists") == 0) {
            DisableSpoutLog();
            spoutSenderNames names;
            const bool exists = names.FindSenderName(argv[2]);
            printf("{\"exists\":%s}\n", exists ? "true" : "false");
            return exists ? 0 : 3;
        }
        if (argc >= 3 && strcmp(argv[1], "--receive") == 0) {
            return check_webview(argv[2], argc >= 4 ? std::max(2, atoi(argv[3])) : 6, true);
        }
        if (argc >= 3 && strcmp(argv[1], "--receive-any") == 0) {
            return check_webview(argv[2], argc >= 4 ? std::max(2, atoi(argv[3])) : 6, false);
        }
        if (argc >= 3 && strcmp(argv[1], "--receive-static") == 0) {
            return check_webview(argv[2], argc >= 4 ? std::max(2, atoi(argv[3])) : 6, false, false, false);
        }
        if (argc >= 3 && strcmp(argv[1], "--receive-cached") == 0) {
            return check_webview(argv[2], argc >= 4 ? std::max(2, atoi(argv[3])) : 6, false, true);
        }
        ComPtr<ID3D11Device> device;
        ComPtr<ID3D11DeviceContext> context;
        require(SUCCEEDED(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr,
                D3D11_CREATE_DEVICE_BGRA_SUPPORT, nullptr, 0, D3D11_SDK_VERSION,
                &device, nullptr, &context)), "Create test graphics device");
        const auto suffix = std::to_string(GetCurrentProcessId());
        const auto name_a = "RustMusic-check-A-" + suffix;
        const auto name_b = "RustMusic-check-B-" + suffix;
        void* sender_a = rustmusic_spout_create(device.Get(), name_a.c_str());
        void* sender_b = rustmusic_spout_create(device.Get(), name_b.c_str());
        require(sender_a && sender_b, "Create independent senders");
        spoutDX receiver_a;
        spoutDX receiver_b;
        require(receiver_a.OpenDirectX11() && receiver_b.OpenDirectX11(), "Open receivers");
        receiver_a.SetReceiverName(name_a.c_str());
        receiver_b.SetReceiverName(name_b.c_str());
        const std::array<unsigned char, 4> color_a{231, 78, 19, 128};
        const std::array<unsigned char, 4> color_b{20, 93, 241, 47};
        auto frame_a = texture(device.Get(), 16, 8, color_a);
        auto frame_b = texture(device.Get(), 8, 16, color_b);
        receive_and_check(receiver_a, sender_a, frame_a.Get(), 16, 8, color_a);
        receive_and_check(receiver_b, sender_b, frame_b.Get(), 8, 16, color_b);
        frame_a = texture(device.Get(), 32, 24, color_a);
        receive_and_check(receiver_a, sender_a, frame_a.Get(), 32, 24, color_a);
        spoutSenderNames names;
        unsigned int width = 0, height = 0;
        DWORD format = 0;
        HANDLE previous_handle = nullptr;
        require(names.GetSenderInfo(name_a.c_str(), width, height, previous_handle, format), "Read initial sender handle");
        for (int song = 0; song < 32; ++song) {
            const auto before = receiver_a.GetSenderFrame();
            const std::array<unsigned char, 4> color{static_cast<unsigned char>(song + 100), 91, 241, 128};
            frame_a = texture(device.Get(), 32, 24, color);
            receive_and_check(receiver_a, sender_a, frame_a.Get(), 32, 24, color);
            HANDLE handle = nullptr;
            require(names.FindSenderName(name_a.c_str()) && names.GetSenderInfo(name_a.c_str(), width, height, handle, format),
                    "Song refresh disconnected the selected sender");
            require(handle && handle == previous_handle, "Same-size frames replaced the receiver's shared texture");
            previous_handle = handle;
            require(receiver_a.GetSenderFrame() > before, "Song refresh reset a connected receiver's frame counter");
        }
        frame_a = texture(device.Get(), 640, 360, color_a);
        receive_and_check(receiver_a, sender_a, frame_a.Get(), 640, 360, color_a);
        check_completed_frames(device.Get(), context.Get(), sender_a, receiver_a, name_a.c_str());
        rustmusic_spout_destroy(sender_a);
        rustmusic_spout_destroy(sender_b);
        require(!names.FindSenderName(name_a.c_str()) && !names.FindSenderName(name_b.c_str()),
                "Closed sender remains registered");
        printf("PASS: independent Spout senders, exact RGBA/alpha, resize, stable song refresh, 64 cross-device checkerboard frames with alpha 0-255 and no stale pixels, unregister\n");
        return 0;
    } catch (const std::exception& error) {
        fprintf(stderr, "FAIL: %s\n", error.what());
        return 1;
    }
}
