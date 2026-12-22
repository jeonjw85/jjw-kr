/**
 * perf-gate.js
 *
 * A hard capability + real-throughput gate for modern browsers.
 * - Compiles a Rust/WASM SIMD benchmark (fails on browsers without Wasm SIMD)
 * - Requires cross-origin isolation, SharedArrayBuffer, Atomics and Workers
 * - Runs a multi-worker WASM/JS compute benchmark
 * - Runs a WebGPU compute shader benchmark
 * - Tests OffscreenCanvas in a worker and WebCodecs support
 * - Optional AudioWorklet / WebTransport gates
 *
 * Usage:
 *   import { runPerfGate } from "./perf-gate.js";
 *   const result = await runPerfGate({ minScore: 60 });
 *   if (!result.pass) { ... }
 */

const WASM_BASE64 = "AGFzbQEAAAABBgFgAX8BfQMCAQAFAwEAEAYJAX8BQYCAwAALBxcCBm1lbW9yeQIACnNpbWRfYmVuY2gAAAqGBAGDBAMFewF/AXsCQAJAIAANAP0MMQiAQDEIgEAxCIBAMQiAQCEBDAELAkACQAJAIABBAUcNAP0MGw2APxsNgD8bDYA/Gw2APyEC/QzVCYA/1QmAP9UJgD/VCYA/IQP9DI4GgD+OBoA/jgaAP44GgD8hBP0MRwOAP0cDgD9HA4A/RwOAPyEFDAELIABBAXEhBiAAQX5xIQD9DBsNgD8bDYA/Gw2APxsNgD8hAv0M1QmAP9UJgD/VCYA/1QmAPyED/QyOBoA/jgaAP44GgD+OBoA/IQT9DEcDgD9HA4A/RwOAP0cDgD8hBQNAIAL9DAgAgD8IAIA/CACAPwgAgD8iAf3mAf0MrMUnN6zFJzesxSc3rMUnNyIH/eQBIAH95gEgB/3kASECIAMgAf3mASAH/eQBIAH95gEgB/3kASEDIAQgAf3mASAH/eQBIAH95gEgB/3kASEEIAUgAf3mASAH/eQBIAH95gEgB/3kASEFIABBfmoiAA0ACyAGRQ0BCyAC/QwIAIA/CACAPwgAgD8IAIA/IgH95gH9DKzFJzesxSc3rMUnN6zFJzciB/3kASECIAMgAf3mASAH/eQBIQMgBCAB/eYBIAf95AEhBCAFIAH95gEgB/3kASEFCyACIAP95AEgBCAF/eQB/eQBIQELIAH9HwMgAf0fAiAB/R8AIAH9HwGSkpILADoEbmFtZQAQD3BlcmZfYmVuY2gud2FzbQENAQAKc2ltZF9iZW5jaAcSAQAPX19zdGFja19wb2ludGVyAE0JcHJvZHVjZXJzAghsYW5ndWFnZQEEUnVzdAAMcHJvY2Vzc2VkLWJ5AQVydXN0Yx0xLjk3LjEgKDhiYWIyNmY0ZiAyMDI2LTA3LTE0KQCdAQ90YXJnZXRfZmVhdHVyZXMJKwtidWxrLW1lbW9yeSsPYnVsay1tZW1vcnktb3B0KxZjYWxsLWluZGlyZWN0LW92ZXJsb25nKwptdWx0aXZhbHVlKw9tdXRhYmxlLWdsb2JhbHMrE25vbnRyYXBwaW5nLWZwdG9pbnQrD3JlZmVyZW5jZS10eXBlcysIc2lnbi1leHQrB3NpbWQxMjg=";

const THREAD_WORKER_SOURCE = `
self.onmessage = function (event) {
    var data = event.data;
    var shared = new Int32Array(data.sab);
    var id = data.id;
    var iters = data.iters;
    var x = ((id + 1) * 2654435761) >>> 0;
    var t0 = performance.now();
    for (var i = 0; i < iters; i++) {
        x ^= x << 13;
        x ^= x >>> 17;
        x ^= x << 5;
    }
    var elapsed = performance.now() - t0;
    Atomics.store(shared, id * 2, x | 0);
    Atomics.store(shared, id * 2 + 1, Math.max(1, Math.round(elapsed)));
    Atomics.add(shared, 64, 1);
    self.postMessage({ id: id, elapsed: elapsed });
};
`;

const DEFAULT_OPTIONS = {
    requireWebGPU: true,
    requireWebGL2: true,
    requireWasmSimd: true,
    requireThreads: true,
    requireOffscreenCanvas: true,
    requireWebCodecs: true,
    requireAudioWorklet: false,
    requireWebTransport: false,
    minHardwareThreads: 4,
    minScore: 60,
    thresholds: {
        wasmGflops: 8,
        threadOpsPerMs: 2000000,
        gpuIterationsPerMs: 20000000,
    },
    references: {
        wasmGflops: 20,
        threadOpsPerMs: 4000000,
        gpuIterationsPerMs: 90000000,
    },
    timeoutMs: 4500,
    debug: false,
};

function mergeOptions(base, override) {
    const out = { ...base, ...override };
    out.thresholds = { ...base.thresholds, ...(override.thresholds || {}) };
    out.references = { ...base.references, ...(override.references || {}) };
    return out;
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
}

function decodeBase64(value) {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

export function detectCapabilities() {
    const nav = typeof navigator !== "undefined" ? navigator : {};
    let webgl2 = false;
    try {
        if (typeof document !== "undefined") {
            const canvas = document.createElement("canvas");
            webgl2 = !!canvas.getContext("webgl2", {
                failIfMajorPerformanceCaveat: true,
            });
        }
    } catch (error) {
        webgl2 = false;
    }

    let audioWorklet = false;
    try {
        audioWorklet =
            typeof AudioWorklet !== "undefined" ||
            (typeof OfflineAudioContext !== "undefined" &&
                "audioWorklet" in OfflineAudioContext.prototype) ||
            (typeof AudioContext !== "undefined" &&
                "audioWorklet" in AudioContext.prototype);
    } catch (error) {
        audioWorklet = false;
    }

    return {
        webgpu: !!(nav && "gpu" in nav && nav.gpu),
        webgl2,
        wasm: typeof WebAssembly !== "undefined",
        offscreenCanvas: typeof OffscreenCanvas !== "undefined",
        worker: typeof Worker !== "undefined",
        sharedArrayBuffer: typeof SharedArrayBuffer !== "undefined",
        atomics: typeof Atomics !== "undefined",
        crossOriginIsolated:
            typeof crossOriginIsolated !== "undefined"
                ? !!crossOriginIsolated
                : !!(typeof self !== "undefined" && self.crossOriginIsolated),
        webCodecs:
            typeof VideoEncoder !== "undefined" &&
            typeof VideoDecoder !== "undefined",
        audioWorklet,
        webTransport: typeof WebTransport !== "undefined",
        hardwareConcurrency: Number(nav && nav.hardwareConcurrency) || 0,
        deviceMemory: Number(nav && nav.deviceMemory) || null,
        userAgent: (nav && nav.userAgent) || "",
    };
}

let wasmPromise = null;

function loadSimdWasm() {
    if (!wasmPromise) {
        wasmPromise = (async () => {
            if (typeof WebAssembly === "undefined") {
                throw new Error("WebAssembly unavailable");
            }
            const bytes = decodeBase64(WASM_BASE64);
            const { instance } = await WebAssembly.instantiate(bytes, {});
            if (!instance || !instance.exports.simd_bench) {
                throw new Error("SIMD export missing");
            }
            return instance.exports;
        })().catch((error) => {
            wasmPromise = null;
            throw error;
        });
    }
    return wasmPromise;
}

function benchWasmSimd(exports) {
    const warmup = 4_000_000;
    const iters = 20_000_000;
    exports.simd_bench(warmup);
    const samples = [];
    let checksum = 0;
    for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        checksum = exports.simd_bench(iters);
        samples.push(performance.now() - t0);
    }
    const ms = median(samples);
    const flops = iters * 32;
    return {
        iters,
        ms,
        gflops: flops / (ms * 1e6),
        samples,
        checksum,
    };
}

function withTimeout(promise, ms, label) {
    let timer = null;
    return Promise.race([
        promise.finally(() => clearTimeout(timer)),
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(label)), ms);
        }),
    ]);
}

function runThreadRound(workers, sab, iters, timeoutMs) {
    return new Promise((resolve, reject) => {
        const shared = new Int32Array(sab);
        Atomics.store(shared, 64, 0);
        let done = 0;
        let settled = false;
        let startedAt = 0;

        const cleanup = () => {
            clearTimeout(timer);
            for (const worker of workers) {
                worker.onmessage = null;
                worker.onerror = null;
            }
        };

        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error("thread benchmark timed out"));
        }, timeoutMs);

        for (let i = 0; i < workers.length; i++) {
            const worker = workers[i];
            worker.onmessage = () => {
                if (settled) return;
                done++;
                if (done === workers.length) {
                    settled = true;
                    cleanup();
                    const finished = Atomics.load(shared, 64);
                    if (finished !== workers.length) {
                        reject(new Error("thread counter mismatch"));
                        return;
                    }
                    resolve(performance.now() - startedAt);
                }
            };
            worker.onerror = (event) => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(new Error(event.message || "worker error"));
            };
        }

        startedAt = performance.now();
        for (let i = 0; i < workers.length; i++) {
            workers[i].postMessage({ sab, id: i, iters });
        }
    });
}

async function benchThreads(options, capabilities) {
    if (!capabilities.worker || !capabilities.sharedArrayBuffer || !capabilities.atomics) {
        throw new Error("Worker/SharedArrayBuffer/Atomics unavailable");
    }
    if (!capabilities.crossOriginIsolated) {
        throw new Error("crossOriginIsolated false (COOP/COEP missing)");
    }
    if (capabilities.hardwareConcurrency < options.minHardwareThreads) {
        throw new Error(
            `Need ${options.minHardwareThreads}+ threads, got ${capabilities.hardwareConcurrency}`,
        );
    }

    const workerCount = Math.min(
        Math.max(2, capabilities.hardwareConcurrency),
        8,
    );
    const url = URL.createObjectURL(
        new Blob([THREAD_WORKER_SOURCE], { type: "text/javascript" }),
    );
    const workers = [];
    try {
        for (let i = 0; i < workerCount; i++) {
            workers.push(new Worker(url));
        }
        const sab = new SharedArrayBuffer(128 * 4);
        const timeoutMs = Math.max(2000, options.timeoutMs);

        await runThreadRound(workers, sab, 2_000_000, timeoutMs);
        const iters = 15_000_000;
        const samples = [];
        for (let i = 0; i < 3; i++) {
            samples.push(await runThreadRound(workers, sab, iters, timeoutMs));
        }
        const ms = median(samples);
        const totalOps = workerCount * iters;
        return {
            workers: workerCount,
            hardwareConcurrency: capabilities.hardwareConcurrency,
            iters,
            ms,
            opsPerMs: totalOps / ms,
            samples,
        };
    } finally {
        for (const worker of workers) {
            worker.terminate();
        }
        URL.revokeObjectURL(url);
    }
}

async function checkOffscreenCanvas() {
    if (
        typeof OffscreenCanvas === "undefined" ||
        typeof Worker === "undefined"
    ) {
        return { supported: false, reason: "OffscreenCanvas/Worker unavailable" };
    }

    let direct = false;
    try {
        const canvas = new OffscreenCanvas(8, 8);
        const ctx = canvas.getContext("2d");
        if (ctx) {
            ctx.fillStyle = "#d98262";
            ctx.fillRect(0, 0, 8, 8);
            direct = true;
        }
    } catch (error) {
        direct = false;
    }

    const source = `
self.onmessage = function (event) {
    var canvas = event.data;
    var ctx = canvas.getContext("2d");
    if (!ctx) {
        self.postMessage({ ok: false });
        return;
    }
    ctx.fillStyle = "#7ba2b3";
    ctx.fillRect(0, 0, 4, 4);
    self.postMessage({ ok: true, width: canvas.width });
};
`;
    const url = URL.createObjectURL(
        new Blob([source], { type: "text/javascript" }),
    );
    const canvas = new OffscreenCanvas(16, 16);
    const worker = new Worker(url);
    try {
        const offscreenWorker = await new Promise((resolve) => {
            const timer = setTimeout(() => resolve(false), 1200);
            worker.onmessage = (event) => {
                clearTimeout(timer);
                resolve(!!(event.data && event.data.ok));
            };
            worker.onerror = () => {
                clearTimeout(timer);
                resolve(false);
            };
            worker.postMessage(canvas, [canvas]);
        });
        return {
            supported: direct && offscreenWorker,
            direct,
            offscreenWorker,
        };
    } finally {
        worker.terminate();
        URL.revokeObjectURL(url);
    }
}

async function checkWebCodecs() {
    if (
        typeof VideoEncoder === "undefined" ||
        typeof VideoDecoder === "undefined"
    ) {
        return { supported: false, reason: "VideoEncoder/VideoDecoder unavailable" };
    }
    const configs = [
        { codec: "vp8", width: 320, height: 180, bitrate: 800000, framerate: 30 },
        { codec: "avc1.42001E", width: 320, height: 180, bitrate: 800000, framerate: 30 },
        { codec: "av01.0.04M.08", width: 320, height: 180, bitrate: 800000, framerate: 30 },
    ];
    let supportedCodec = null;
    for (const config of configs) {
        try {
            const result = await VideoEncoder.isConfigSupported(config);
            if (result && result.supported) {
                supportedCodec = config.codec;
                break;
            }
        } catch (error) {
            // Try the next codec.
        }
    }
    let decodeSupported = false;
    try {
        const result = await VideoDecoder.isConfigSupported({
            codec: supportedCodec || "vp8",
            codedWidth: 320,
            codedHeight: 180,
        });
        decodeSupported = !!(result && result.supported);
    } catch (error) {
        decodeSupported = false;
    }
    return {
        supported: !!supportedCodec,
        encodeCodec: supportedCodec,
        decodeSupported,
    };
}

const GPU_SHADER = `
@group(0) @binding(0) var<storage, read_write> out: array<u32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    var x = gid.x + 1u;
    for (var i = 0u; i < 2048u; i = i + 1u) {
        x = x * 1664525u + 1013904223u;
        x = x ^ (x >> 16u);
        x = x * 2246822519u;
    }
    out[gid.x] = x;
}
`;

async function benchWebGPU(timeoutMs) {
    if (typeof navigator === "undefined" || !navigator.gpu) {
        throw new Error("navigator.gpu unavailable");
    }
    const adapter = await withTimeout(
        navigator.gpu.requestAdapter({ powerPreference: "high-performance" }),
        timeoutMs,
        "WebGPU adapter timeout",
    );
    if (!adapter) {
        throw new Error("No WebGPU adapter");
    }
    if (adapter.isFallbackAdapter) {
        throw new Error("WebGPU adapter is fallback/software");
    }
    const device = await withTimeout(
        adapter.requestDevice(),
        timeoutMs,
        "WebGPU device timeout",
    );
    try {
        const count = 8192;
        const module = device.createShaderModule({ code: GPU_SHADER });
        const pipeline = device.createComputePipeline({
            layout: "auto",
            compute: { module, entryPoint: "main" },
        });
        const usage = {
            STORAGE: 0x80,
            COPY_SRC: 0x4,
            COPY_DST: 0x8,
            MAP_READ: 0x1,
        };
        const outBuffer = device.createBuffer({
            size: count * 4,
            usage: usage.STORAGE | usage.COPY_SRC | usage.COPY_DST,
        });
        const readBuffer = device.createBuffer({
            size: count * 4,
            usage: usage.COPY_DST | usage.MAP_READ,
        });
        const bindGroup = device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: { buffer: outBuffer } }],
        });

        async function run(dispatches) {
            const encoder = device.createCommandEncoder();
            const pass = encoder.beginComputePass();
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, bindGroup);
            for (let i = 0; i < dispatches; i++) {
                pass.dispatchWorkgroups(count / 64);
            }
            pass.end();
            encoder.copyBufferToBuffer(outBuffer, 0, readBuffer, 0, count * 4);
            const t0 = performance.now();
            device.queue.submit([encoder.finish()]);
            await readBuffer.mapAsync(1);
            const ms = performance.now() - t0;
            const view = new Uint32Array(readBuffer.getMappedRange());
            const checksum = (view[0] ^ view[count - 1]) >>> 0;
            readBuffer.unmap();
            return { ms, checksum };
        }

        await withTimeout(run(1), timeoutMs, "WebGPU warmup timeout");
        const samples = [];
        let checksum = 0;
        for (let i = 0; i < 3; i++) {
            const result = await withTimeout(
                run(4),
                timeoutMs,
                "WebGPU benchmark timeout",
            );
            samples.push(result.ms);
            checksum ^= result.checksum;
        }
        const ms = median(samples);
        const iterations = count * 2048 * 4;
        const info = adapter.info || null;
        return {
            adapter: info
                ? {
                      vendor: info.vendor || "",
                      architecture: info.architecture || "",
                      device: info.device || "",
                      description: info.description || "",
                  }
                : null,
            ms,
            iterations,
            iterationsPerMs: iterations / ms,
            samples,
            checksum,
        };
    } finally {
        try {
            device.destroy();
        } catch (error) {
            // Ignore destroy errors.
        }
    }
}

export async function runPerfGate(userOptions = {}) {
    const options = mergeOptions(DEFAULT_OPTIONS, userOptions);
    const startedAt = performance.now();
    const capabilities = detectCapabilities();
    const failures = [];
    const benchmarks = {};
    const scores = {};
    const debug = (...args) => {
        if (options.debug) console.debug("[perf-gate]", ...args);
    };

    const requireFeature = (name, ok, reason) => {
        if (!ok) failures.push(`${name}: ${reason}`);
    };

    if (options.requireWebGPU) {
        requireFeature(
            "webgpu",
            capabilities.webgpu,
            "navigator.gpu unavailable",
        );
    }
    if (options.requireWebGL2) {
        requireFeature(
            "webgl2",
            capabilities.webgl2,
            "hardware WebGL2 context unavailable",
        );
    }
    if (options.requireAudioWorklet) {
        requireFeature(
            "audioWorklet",
            capabilities.audioWorklet,
            "AudioWorklet unavailable",
        );
    }
    if (options.requireWebTransport) {
        requireFeature(
            "webTransport",
            capabilities.webTransport,
            "WebTransport unavailable",
        );
    }
    if (options.requireThreads) {
        requireFeature(
            "threads",
            capabilities.worker &&
                capabilities.sharedArrayBuffer &&
                capabilities.atomics,
            "Worker/SharedArrayBuffer/Atomics unavailable",
        );
        requireFeature(
            "crossOriginIsolated",
            capabilities.crossOriginIsolated,
            "COOP/COEP headers missing",
        );
        if (capabilities.hardwareConcurrency < options.minHardwareThreads) {
            failures.push(
                `hardwareConcurrency: need ${options.minHardwareThreads}+ threads, got ${capabilities.hardwareConcurrency}`,
            );
        }
    }

    if (options.requireWasmSimd) {
        try {
            const wasm = await loadSimdWasm();
            const result = benchWasmSimd(wasm);
            benchmarks.wasmSimd = result;
            scores.wasmSimd = clamp(
                (result.gflops / options.references.wasmGflops) * 100,
                0,
                100,
            );
            if (result.gflops < options.thresholds.wasmGflops) {
                failures.push(
                    `wasmSimd: ${result.gflops.toFixed(2)} GFLOPS below ${options.thresholds.wasmGflops}`,
                );
            }
            debug("wasm simd", result);
        } catch (error) {
            failures.push(`wasmSimd: ${error.message}`);
        }
    }

    if (options.requireOffscreenCanvas) {
        const result = await checkOffscreenCanvas();
        benchmarks.offscreenCanvas = result;
        if (!result.supported) {
            failures.push(
                `offscreenCanvas: ${result.reason || "worker transfer failed"}`,
            );
        }
        debug("offscreen canvas", result);
    }

    if (options.requireWebCodecs) {
        const result = await checkWebCodecs();
        benchmarks.webCodecs = result;
        if (!result.supported) {
            failures.push(
                `webCodecs: ${result.reason || "no supported encode config"}`,
            );
        }
        debug("webcodecs", result);
    }

    if (
        options.requireThreads &&
        capabilities.worker &&
        capabilities.sharedArrayBuffer &&
        capabilities.atomics &&
        capabilities.crossOriginIsolated &&
        capabilities.hardwareConcurrency >= options.minHardwareThreads
    ) {
        try {
            const result = await benchThreads(options, capabilities);
            benchmarks.threads = result;
            scores.threads = clamp(
                (result.opsPerMs / options.references.threadOpsPerMs) * 100,
                0,
                100,
            );
            if (result.opsPerMs < options.thresholds.threadOpsPerMs) {
                failures.push(
                    `threads: ${Math.round(result.opsPerMs)} ops/ms below ${options.thresholds.threadOpsPerMs}`,
                );
            }
            debug("threads", result);
        } catch (error) {
            failures.push(`threads: ${error.message}`);
        }
    }

    if (options.requireWebGPU && capabilities.webgpu) {
        try {
            const result = await benchWebGPU(options.timeoutMs);
            benchmarks.webgpu = result;
            scores.webgpu = clamp(
                (result.iterationsPerMs /
                    options.references.gpuIterationsPerMs) *
                    100,
                0,
                100,
            );
            if (
                result.iterationsPerMs <
                options.thresholds.gpuIterationsPerMs
            ) {
                failures.push(
                    `webgpu: ${Math.round(result.iterationsPerMs)} iter/ms below ${options.thresholds.gpuIterationsPerMs}`,
                );
            }
            debug("webgpu", result);
        } catch (error) {
            failures.push(`webgpu: ${error.message}`);
        }
    }

    const scoreValues = Object.values(scores);
    const totalScore = scoreValues.length
        ? scoreValues.reduce((sum, value) => sum + value, 0) /
          scoreValues.length
        : 0;

    if (totalScore < options.minScore) {
        failures.push(
            `score: ${totalScore.toFixed(1)} below ${options.minScore}`,
        );
    }

    const result = {
        pass: failures.length === 0,
        score: Math.round(totalScore * 10) / 10,
        scores,
        capabilities,
        benchmarks,
        thresholds: options.thresholds,
        failures,
        elapsedMs: performance.now() - startedAt,
    };
    debug("result", result);
    return result;
}

export default runPerfGate;
