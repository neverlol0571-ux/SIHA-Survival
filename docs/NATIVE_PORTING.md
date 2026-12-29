# HTML → Native Android APK

## Goal

Replace the browser-based presentation/runtime with a native application without replacing account identity, saved data, session services, or the network protocol.

## Keep stable

- Protocol envelope and message names.
- Authentication token semantics.
- Player/profile identifiers.
- Cloud-save data model and ownership rules.
- Server-side validation and session authority.
- Asset versioning and patch metadata.

## Replaceable

- HTML/CSS menu and HUD → native UI.
- DOM input events → Android touch/controller input adapter.
- Web renderer → native engine renderer.
- Browser storage → Android secure storage.
- Browser lifecycle → Android lifecycle adapter.

## Migration sequence

1. Build the HTML client against protocol v1.
2. Add contract tests using recorded request/response fixtures.
3. Implement a native client that passes the same contract tests.
4. Port rendering and input independently from networking.
5. Verify registration, login, reconnect, session join/leave, and cloud-save compatibility.
6. Package a signed Android APK only after native build and device tests pass.

## Language choices

- C++ or Rust can host performance-sensitive engine code.
- C# is suitable for a .NET/Unity-oriented engine stack.
- Kotlin is the Android integration layer.
- Python is useful for tooling, content conversion, automated tests, and build scripts.

Avoid a multi-language rewrite without profiling. Start with one primary runtime and add native modules only when there is a measured reason.
