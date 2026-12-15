window.J2MEPlayer = (function() {
  var WASM_LINEAR_MEMORY = 33554432; // 32MB safe limit for JioPhone 512MB RAM

  function ensureBridge() {
    if (window.KaiJ2ME) return Promise.resolve(window.KaiJ2ME);
    return System.import("./assets/index-legacy-ByIZ9Gmq.js").then(function() {
      if (!window.KaiJ2ME) throw new Error("J2ME compiler bridge failed to load");
      return window.KaiJ2ME;
    });
  }

  function convertIconToDataUrl(record) {
    return new Promise(function(resolve) {
      if (!record) return resolve("");
      if (typeof record.iconDataUrl === "string" && record.iconDataUrl.indexOf("data:") === 0) {
        return resolve(record.iconDataUrl);
      }
      var raw = record.iconBytes || record.icon || record.iconData;
      if (!raw) return resolve("");
      if (typeof raw === "string") return resolve(raw);
      try {
        var blob = raw instanceof Blob ? raw : new Blob([raw], { type: record.iconMime || "image/png" });
        var reader = new FileReader();
        reader.onload = function() { resolve(reader.result || ""); };
        reader.onerror = function() { resolve(""); };
        reader.readAsDataURL(blob);
      } catch (e) {
        resolve("");
      }
    });
  }

  // Compile JAR on Install & return { jarHash, name, iconData }
  function compileAndExtract(fileName, arrayBuffer, onStatus) {
    var bridgeRef = null;
    var recordRef = null;

    return ensureBridge()
      .then(function(bridge) {
        bridgeRef = bridge;
        var bytes = new Uint8Array(arrayBuffer);
        return bridge.installAndCompile({
          fileName: fileName,
          bytes: bytes,
          compile: bridge.compileJar,
          onPhase: function(phase) {
            if (!onStatus) return;
            if (phase === "checking") onStatus("Checking JAR...");
            else if (phase === "loading-compiler") onStatus("Loading asm.js compiler...");
            else if (phase === "compiling" || phase === "recompiling") onStatus("Compiling bytecode...");
            else if (phase === "analyzing") onStatus("Extracting icon & name...");
            else if (phase === "saving") onStatus("Saving binary...");
          }
        });
      })
      .then(function(result) {
        recordRef = result.record;
        return convertIconToDataUrl(recordRef);
      })
      .then(function(iconData) {
        var autoName = (recordRef && (recordRef.title || recordRef.midletName || recordRef.name)) || fileName.replace(/\.jar$/i, "");
        return {
          jarHash: recordRef.jarHash,
          name: autoName,
          iconData: iconData
        };
      });
  }

  // Boot Pre-Compiled JAR on Canvas
  function start(opts) {
    var canvas = opts.canvas;
    var ctx = canvas.getContext("2d");
    var jarHash = opts.jarHash;
    var onStatus = opts.onStatus || function() {};
    var onReady = opts.onReady || function() {};
    var onError = opts.onError || function(msg) { alert(msg); };

    var activeRuntime = null;
    var vmLoopId = null;
    var isRunning = false;
    var savedBinary = null;

    // OmniJ2ME Kt Enum Keycodes:
    // 0=Up(5), 1=Down(0), 2=Left(7), 3=Right(9), 4=Fire/Select(8), 5=SoftLeft/Menu(4), 6=SoftRight/Back(6)
    var keyMap = {
      "UP": 0,
      "DOWN": 1,
      "LEFT": 2,
      "RIGHT": 3,
      "SELECT": 4,
      "MENU": 5,
      "BACK": 6,
      "1": 8,
      "2": 9,
      "3": 10,
      "*": 17,
      "#": 18
    };

    onStatus("Loading compiled binary...");
    ensureBridge()
      .then(function(bridge) {
        return bridge.services.loadCompiledBinaryStatus(jarHash);
      })
      .then(function(statusRes) {
        if (!statusRes || statusRes.status !== "ready" || !statusRes.binary) {
          throw new Error("Compiled binary missing! Reinstall JAR.");
        }
        savedBinary = statusRes.binary;
        onStatus("Starting J2ME Runtime...");
        return System.import("./assets/j2meRuntimeLoader-legacy-C0Nn6tjk.js");
      })
      .then(function(loaderMod) {
        var loadJ2MERuntime = loaderMod.l || (loaderMod.j && loaderMod.j.loadJ2MERuntime);
        if (!loadJ2MERuntime) throw new Error("Runtime loader not found");

        return loadJ2MERuntime({
          target: "asmjs",
          baseUrl: "./assets/static/",
          linearMemoryBytes: WASM_LINEAR_MEMORY
        });
      })
      .then(function(runtime) {
        activeRuntime = runtime;
        onStatus("Booting Game...");

        var created = runtime.createVM(savedBinary, "", { paintFpsLimit: 60, showFpsOverlay: false }, null);
        if (!created) throw new Error("JVM createVM failed");

        if (runtime.vmSetSliceBudget) {
          try { runtime.vmSetSliceBudget(200000); } catch (e) {}
        }
        if (runtime.resizeFramebuffer) {
          runtime.resizeFramebuffer(canvas.width || 240, canvas.height || 320);
        }

        isRunning = true;
        onReady();

        var imgData = null;
        function stepFrame() {
          if (!isRunning || !activeRuntime) return;
          var frameStart = performance.now();
          try {
            for (var steps = 0; steps < 24; steps++) {
              var res = activeRuntime.stepVMAndPresent(true);
              if (res && res.presented && res.pixels && res.width > 0 && res.height > 0) {
                if (canvas.width !== res.width || canvas.height !== res.height) {
                  canvas.width = res.width;
                  canvas.height = res.height;
                  imgData = null;
                }
                if (!imgData) imgData = ctx.createImageData(res.width, res.height);
                imgData.data.set(res.pixels);
                ctx.putImageData(imgData, 0, 0);
                break;
              }
              if (performance.now() - frameStart > 14) break;
            }
          } catch (err) {
            console.error("[JVM Frame Error]", err);
          }
          vmLoopId = requestAnimationFrame(stepFrame);
        }
        vmLoopId = requestAnimationFrame(stepFrame);
      })
      .catch(function(err) {
        onError(err.message || "Failed to start Java VM");
      });

    return {
      keyDown: function(action) {
        var code = keyMap[action];
        if (code !== undefined && activeRuntime && activeRuntime.setKeyPressed) {
          activeRuntime.setKeyPressed(code, true);
        }
      },
      keyUp: function(action) {
        var code = keyMap[action];
        if (code !== undefined && activeRuntime && activeRuntime.setKeyPressed) {
          activeRuntime.setKeyPressed(code, false);
        }
      },
      stop: function() {
        isRunning = false;
        if (vmLoopId) {
          cancelAnimationFrame(vmLoopId);
          vmLoopId = null;
        }
        if (activeRuntime) {
          try { activeRuntime.destroyVM(); activeRuntime.dispose(); } catch (e) {}
          activeRuntime = null;
        }
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    };
  }

  return {
    compileAndExtract: compileAndExtract,
    start: start
  };
})();