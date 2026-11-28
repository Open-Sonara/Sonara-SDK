/* Sonara's custom component bridge (MODULES.md, "The bridge") as a classic script with no dependencies: the same
   helper as the TypeScript SDK's sonara-sdk/component. Copy it into the component's files and load it first:
     <script src="component.js"></script>
     <script>var sonara = SonaraComponent.connect({ playback: function (message) { ... } });</script>
   connect(handlers, options) sends "ready", calls handlers[message.type] with Sonara's messages (only from the
   parent frame, only with sonara: 1), and returns request(method, params), resize(height),
   playback.{play, pause, toggle, next, previous, seek(ms)}, navigate(path), runAction(action, value),
   storage.{get, set, remove} and close(). Requests time out after 10 s (options.timeoutMs). */
(function () {
  "use strict";

  function bridgeError(code, message) {
    var error = new Error(message);
    error.name = "BridgeError";
    error.code = code;
    return error;
  }

  function connect(handlers, options) {
    handlers = handlers || {};
    options = options || {};
    var frame = options.window || window;
    var timeoutMs = options.timeoutMs || 10000;
    var next = 1;
    var pending = {};

    function send(message) {
      frame.parent.postMessage(message, "*");
    }

    function listener(event) {
      if (event.source !== frame.parent) return;
      var message = event.data;
      if (!message || typeof message !== "object" || message.sonara !== 1 || typeof message.type !== "string") return;
      if (message.type === "response") {
        var waiting = pending[message.id];
        if (!waiting) return;
        delete pending[message.id];
        clearTimeout(waiting.timer);
        if (message.ok) waiting.resolve(message.result);
        else {
          var error = message.error || {};
          waiting.reject(bridgeError(error.code || "refused", error.message || "Refused"));
        }
        return;
      }
      var handler = handlers[message.type];
      if (typeof handler === "function") handler(message);
    }
    frame.addEventListener("message", listener);

    function request(method, params) {
      return new Promise(function (resolve, reject) {
        var id = next++;
        pending[id] = {
          resolve: resolve,
          reject: reject,
          timer: setTimeout(function () {
            delete pending[id];
            reject(bridgeError("timeout", "Sonara didn't answer"));
          }, timeoutMs),
        };
        send({ sonara: 1, type: "request", id: id, method: method, params: params || {} });
      });
    }

    function simple(method) {
      return function () {
        return request(method);
      };
    }

    send({ sonara: 1, type: "ready" });
    return {
      request: request,
      resize: function (height) {
        send({ sonara: 1, type: "resize", height: Math.min(1200, Math.max(40, Math.round(height))) });
      },
      playback: {
        play: simple("playback.play"),
        pause: simple("playback.pause"),
        toggle: simple("playback.toggle"),
        next: simple("playback.next"),
        previous: simple("playback.previous"),
        seek: function (positionMs) {
          return request("playback.seek", { position_ms: Math.max(0, Math.round(positionMs)) });
        },
      },
      navigate: function (path) {
        return request("navigate", { path: path });
      },
      runAction: function (action, value) {
        return request("action.run", value === undefined ? { action: action } : { action: action, value: value });
      },
      storage: {
        get: function (key) {
          return request("storage.get", { key: key });
        },
        set: function (key, value) {
          return request("storage.set", { key: key, value: value });
        },
        remove: function (key) {
          return request("storage.remove", { key: key });
        },
      },
      close: function () {
        frame.removeEventListener("message", listener);
        for (var id in pending) {
          clearTimeout(pending[id].timer);
          pending[id].reject(bridgeError("closed", "The bridge was closed"));
        }
        pending = {};
      },
    };
  }

  window.SonaraComponent = { connect: connect };
})();
