#include "SpoutDX.h"
#include <memory>

extern "C" {
void* rustmusic_spout_create(ID3D11Device* device, const char* name) noexcept {
    if (!device || !name || !name[0] || strlen(name) > 240) return nullptr;
    try {
        // The renderer's stdout is a JSON control channel.
        DisableSpoutLog();
        auto sender = std::make_unique<spoutDX>();
        if (!sender->OpenDirectX11(device) || !sender->SetSenderName(name)) return nullptr;
        sender->SetSenderFormat(DXGI_FORMAT_R8G8B8A8_UNORM);
        return sender.release();
    } catch (...) {
        return nullptr;
    }
}

bool rustmusic_spout_send(void* sender, ID3D11Texture2D* texture) noexcept {
    if (!sender || !texture) return false;
    try {
        return static_cast<spoutDX*>(sender)->SendTexture(texture);
    } catch (...) {
        return false;
    }
}

bool rustmusic_spout_refresh(void* sender, ID3D11Texture2D* texture) noexcept {
    if (!sender || !texture) return false;
    try {
        return static_cast<spoutDX*>(sender)->RefreshSender(texture);
    } catch (...) {
        return false;
    }
}

void rustmusic_spout_destroy(void* sender) noexcept {
    try {
        delete static_cast<spoutDX*>(sender);
    } catch (...) {}
}
}
