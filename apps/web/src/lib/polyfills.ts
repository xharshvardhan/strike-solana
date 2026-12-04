"use client";

import { Buffer } from "buffer";

if (typeof window !== "undefined" && typeof (globalThis as { Buffer?: unknown }).Buffer === "undefined") {
  (globalThis as { Buffer?: typeof Buffer }).Buffer = Buffer;
}
