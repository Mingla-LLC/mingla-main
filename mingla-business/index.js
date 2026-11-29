// #4656 — install the secure random source before any route module evaluates.
import "./src/lib/installSecureRandom";
import "expo-router/entry";
