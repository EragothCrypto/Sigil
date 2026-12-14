import { z } from "zod";

// Configure before importing the app's schemas: browser CSP forbids dynamic code.
z.config({ jitless: true });
