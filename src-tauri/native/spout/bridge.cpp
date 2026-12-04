#include "SpoutDX.h"
#include <memory>
#include <wrl/client.h>

class LyricsSender : public spoutDX {
    Microsoft::WRL::ComPtr<ID3D11Query> copy_finished;
public:
    bool Initialize(ID3D11Device* device, const char* name) {
        D3D11_QUERY_DESC query{D3D11_QUERY_EVENT, 0};
        return OpenDirectX11(device) && SetSenderName(name)
            && SUCCEEDED(device->CreateQuery(&query, &copy_finished));
    }

    bool SendCompletedTexture(ID3D11Texture2D* texture) {
        D3D11_TEXTURE2D_DESC desc{};
        texture->GetDesc(&desc);
        if (!desc.Width || !desc.Height || !CheckSender(desc.Width, desc.Height, desc.Format)) return false;
        if (!frame.CheckTextureAccess(m_pSharedTexture)) return true;
        // Flush only submits work. Keep the receiver mutex until the GPU copy
        // completes, otherwise a second device can sample a partially written frame.
        m_pImmediateContext->CopyResource(m_pSharedTexture, texture);
        m_pImmediateContext->End(copy_finished.Get());
        m_pImmediateContext->Flush();
        const auto deadline = GetTickCount64() + 1000;
        HRESULT result;
        while ((result = m_pImmediateContext->GetData(copy_finished.Get(), nullptr, 0,
                D3D11_ASYNC_GETDATA_DONOTFLUSH)) == S_FALSE && GetTickCount64() < deadline) {
            SwitchToThread();
        }
        if (result == S_OK) frame.SetNewFrame();
        frame.AllowTextureAccess(m_pSharedTexture);
        return result == S_OK;
    }
};

extern "C" {
void* rustmusic_spout_create(ID3D11Device* device, const char* name) noexcept {
    if (!device || !name || !name[0] || strlen(name) > 240) return nullptr;
    try {
        // The renderer's stdout is a JSON control channel.
        DisableSpoutLog();
        auto sender = std::make_unique<LyricsSender>();
        if (!sender->Initialize(device, name)) return nullptr;
        sender->SetSenderFormat(DXGI_FORMAT_R8G8B8A8_UNORM);
        return sender.release();
    } catch (...) {
        return nullptr;
    }
}

bool rustmusic_spout_send(void* sender, ID3D11Texture2D* texture) noexcept {
    if (!sender || !texture) return false;
    try {
        return static_cast<LyricsSender*>(sender)->SendCompletedTexture(texture);
    } catch (...) {
        return false;
    }
}

void rustmusic_spout_destroy(void* sender) noexcept {
    try {
        delete static_cast<LyricsSender*>(sender);
    } catch (...) {}
}
}
