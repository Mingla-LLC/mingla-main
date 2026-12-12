// #4847: import for its side effect in a function's entry file. Switches the test send lock on for every
// email and WhatsApp send this function makes, only when MINGLA_SEND_ALLOWLIST is set (never in production).
import { installSendGuard } from "./sendGuard.ts";

installSendGuard();
