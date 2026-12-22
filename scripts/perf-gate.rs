#![no_std]
use core::arch::wasm32::*;
use core::panic::PanicInfo;

#[panic_handler]
fn panic(_: &PanicInfo) -> ! {
    loop {}
}

#[no_mangle]
pub extern "C" fn simd_bench(iters: u32) -> f32 {
    let mut a = f32x4_splat(1.0001f32);
    let mut b = f32x4_splat(1.0002f32);
    let mut c = f32x4_splat(1.0003f32);
    let mut d = f32x4_splat(1.0004f32);
    let m = f32x4_splat(1.000001f32);
    let add = f32x4_splat(0.00001f32);
    for _ in 0..iters {
        a = f32x4_add(f32x4_mul(a, m), add);
        b = f32x4_add(f32x4_mul(b, m), add);
        c = f32x4_add(f32x4_mul(c, m), add);
        d = f32x4_add(f32x4_mul(d, m), add);
    }
    let s = f32x4_add(f32x4_add(a, b), f32x4_add(c, d));
    f32x4_extract_lane::<0>(s)
        + f32x4_extract_lane::<1>(s)
        + f32x4_extract_lane::<2>(s)
        + f32x4_extract_lane::<3>(s)
}
