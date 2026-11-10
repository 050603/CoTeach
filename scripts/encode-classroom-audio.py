"""Encode a normalized classroom PCM WAV to a compact playback-only MP3.

The caller bounds concurrency/time and keeps original provider bytes unchanged.
Uses the system LAME library; no model, network, or Python package is involved.
"""
import ctypes
import ctypes.util
import io
import sys
import wave


def encode(source):
    with wave.open(io.BytesIO(source), "rb") as wav:
        channels, rate, frames = wav.getnchannels(), wav.getframerate(), wav.getnframes()
        if wav.getsampwidth() != 2 or channels not in (1, 2) or rate not in (16000, 22050, 24000, 32000, 44100, 48000):
            raise ValueError("Playback encoding requires supported 16-bit PCM WAV")
        if frames <= 0 or frames > rate * 900:
            raise ValueError("Classroom audio duration is outside encoding bounds")
        pcm = wav.readframes(frames)
    if len(pcm) != frames * channels * 2:
        raise ValueError("Truncated PCM WAV")
    lib = ctypes.CDLL(ctypes.util.find_library("mp3lame") or "libmp3lame.so.0")
    ptr, integer, byteptr = ctypes.c_void_p, ctypes.c_int, ctypes.POINTER(ctypes.c_ubyte)
    shortptr = ctypes.POINTER(ctypes.c_short)
    lib.lame_init.restype = ptr
    for name in ("lame_set_num_channels", "lame_set_in_samplerate", "lame_set_out_samplerate", "lame_set_brate", "lame_set_quality", "lame_set_bWriteVbrTag"):
        getattr(lib, name).argtypes = [ptr, integer]
        getattr(lib, name).restype = integer
    lib.lame_init_params.argtypes, lib.lame_init_params.restype = [ptr], integer
    lib.lame_encode_buffer.argtypes = [ptr, shortptr, shortptr, integer, byteptr, integer]
    lib.lame_encode_buffer.restype = integer
    lib.lame_encode_buffer_interleaved.argtypes = [ptr, shortptr, integer, byteptr, integer]
    lib.lame_encode_buffer_interleaved.restype = integer
    lib.lame_encode_flush.argtypes, lib.lame_encode_flush.restype = [ptr, byteptr, integer], integer
    lib.lame_get_lametag_frame.argtypes = [ptr, byteptr, ctypes.c_size_t]
    lib.lame_get_lametag_frame.restype = ctypes.c_size_t
    lib.lame_close.argtypes, lib.lame_close.restype = [ptr], integer
    encoder = lib.lame_init()
    if not encoder:
        raise RuntimeError("Cannot initialize playback encoder")
    try:
        for name, value in (("num_channels", channels), ("in_samplerate", rate), ("out_samplerate", rate),
                            ("brate", 64), ("quality", 2), ("bWriteVbrTag", 1)):
            if getattr(lib, "lame_set_" + name)(encoder, value) < 0:
                raise RuntimeError("Cannot configure playback encoder")
        if lib.lame_init_params(encoder) < 0:
            raise RuntimeError("Cannot prepare playback encoder")
        result = bytearray()
        block_frames = 11520
        output = (ctypes.c_ubyte * (int(1.25 * block_frames) + 7200))()
        for start in range(0, frames, block_frames):
            count = min(block_frames, frames - start)
            block = pcm[start * channels * 2:(start + count) * channels * 2]
            samples = (ctypes.c_short * (count * channels)).from_buffer_copy(block)
            if sys.byteorder != "little":
                raise ValueError("Playback encoder requires little-endian PCM host")
            if channels == 1:
                size = lib.lame_encode_buffer(encoder, samples, samples, count, output, len(output))
            else:
                size = lib.lame_encode_buffer_interleaved(encoder, samples, count, output, len(output))
            if size < 0:
                raise RuntimeError("Playback encoding failed")
            result.extend(bytes(output[:size]))
        size = lib.lame_encode_flush(encoder, output, len(output))
        if size < 0:
            raise RuntimeError("Cannot finish playback audio")
        result.extend(bytes(output[:size]))
        tag_size = lib.lame_get_lametag_frame(encoder, output, len(output))
        if tag_size and tag_size <= len(output) and tag_size <= len(result):
            result[:tag_size] = bytes(output[:tag_size])
        return bytes(result)
    finally:
        lib.lame_close(encoder)


if __name__ == "__main__":
    try:
        raw = sys.stdin.buffer.read(64 * 1024 * 1024 + 1)
        if len(raw) > 64 * 1024 * 1024:
            raise ValueError("Classroom WAV exceeds encoding bounds")
        sys.stdout.buffer.write(encode(raw))
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
