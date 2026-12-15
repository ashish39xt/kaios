(function () {
  var entry = document.getElementById("vite-legacy-entry");
  var source = entry && entry.getAttribute("data-src");
  if (!source) throw new Error("KaiOS legacy entry is missing data-src");
  if (typeof System === "undefined" || typeof System.import !== "function") {
    throw new Error("KaiOS legacy module loader is unavailable");
  }
  System.import(source).catch(function (error) {
    setTimeout(function () { throw error; }, 0);
  });
}());
