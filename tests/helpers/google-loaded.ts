// Loads Google's library before the tests start. Node loads a package once per test file, and this one takes from a
// quarter of a second on a quiet Mac to three on a busy one. A test that imports a tool's entry point would otherwise
// load it inside its own 5 seconds. The repo's own modules are still loaded afresh by each test that asks for that.

import "googleapis/build/src/apis/drive/index.js";
import "googleapis/build/src/apis/gmail/index.js";
import "googleapis/build/src/apis/sheets/index.js";
import "google-auth-library";
