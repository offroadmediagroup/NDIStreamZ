# Optional: bundle the NDI runtime

By default NDIStreamZ uses the NDI runtime that NDI Tools (or the NDI Runtime
installer) puts on the machine, and asks the user to install it if missing.

To ship the runtime inside the app instead, copy the redistributable files from
the NDI SDK here before building, and read the NDI SDK license first (it has
attribution and EULA requirements for redistribution):

- `win/Processing.NDI.Lib.x64.dll`
- `mac/libndi.dylib`

They are copied to `resources/ndi/` in the packaged app and picked up
automatically. Nothing in these folders is committed.
