//! Spout's SDK shares the straight-alpha D3D11 texture without CPU readback.
use std::{ffi::{c_char, c_void, CString}, ptr::NonNull};
use windows::{core::Interface, Win32::Graphics::Direct3D11::{ID3D11Device, ID3D11Texture2D}};

extern "C" {
    fn rustmusic_spout_create(device: *mut c_void, name: *const c_char) -> *mut c_void;
    fn rustmusic_spout_send(sender: *mut c_void, texture: *mut c_void) -> bool;
    fn rustmusic_spout_refresh(sender: *mut c_void, texture: *mut c_void) -> bool;
    fn rustmusic_spout_destroy(sender: *mut c_void);
}

pub(super) struct SpoutSender {
    sender: NonNull<c_void>,
    // Spout borrows the caller's device; retain it until the SDK has shut down.
    _device: ID3D11Device,
    name: String,
}

impl SpoutSender {
    pub(super) fn new(device: &ID3D11Device, name: &str) -> Result<Self, String> {
        if name.is_empty() || name.len() > 240 {
            return Err("Spout 输出名称需要为 1 到 240 字节".to_owned());
        }
        let encoded = CString::new(name).map_err(|_| "Spout 输出名称包含无效字符".to_owned())?;
        let sender = NonNull::new(unsafe { rustmusic_spout_create(device.as_raw(), encoded.as_ptr()) })
            .ok_or("创建 Spout 输出失败")?;
        Ok(Self { sender, _device: device.clone(), name: name.to_owned() })
    }

    pub(super) fn name(&self) -> &str { &self.name }

    pub(super) fn refresh(&mut self, texture: &ID3D11Texture2D) -> Result<(), String> {
        if unsafe { rustmusic_spout_refresh(self.sender.as_ptr(), texture.as_raw()) } {
            Ok(())
        } else {
            Err("Spout 切歌画面刷新失败".to_owned())
        }
    }

    pub(super) fn send(&mut self, texture: &ID3D11Texture2D) -> Result<(), String> {
        if unsafe { rustmusic_spout_send(self.sender.as_ptr(), texture.as_raw()) } {
            Ok(())
        } else {
            Err("Spout 画面发送失败，请检查显卡及接收端".to_owned())
        }
    }
}

impl Drop for SpoutSender {
    fn drop(&mut self) { unsafe { rustmusic_spout_destroy(self.sender.as_ptr()); } }
}
