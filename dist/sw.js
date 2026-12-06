/**
 * Copyright 2018 Google Inc. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// If the loader is already loaded, just stop.
if (!self.define) {
  let registry = {};

  // Used for `eval` and `importScripts` where we can't get script URL by other means.
  // In both cases, it's safe to use a global var because those functions are synchronous.
  let nextDefineUri;

  const singleRequire = (uri, parentUri) => {
    uri = new URL(uri + ".js", parentUri).href;
    return registry[uri] || (
      
        new Promise(resolve => {
          if ("document" in self) {
            const script = document.createElement("script");
            script.src = uri;
            script.onload = resolve;
            document.head.appendChild(script);
          } else {
            nextDefineUri = uri;
            importScripts(uri);
            resolve();
          }
        })
      
      .then(() => {
        let promise = registry[uri];
        if (!promise) {
          throw new Error(`Module ${uri} didn’t register its module`);
        }
        return promise;
      })
    );
  };

  self.define = (depsNames, factory) => {
    const uri = nextDefineUri || ("document" in self ? document.currentScript.src : "") || location.href;
    if (registry[uri]) {
      // Module is already loading or loaded.
      return;
    }
    let exports = {};
    const require = depUri => singleRequire(depUri, uri);
    const specialDeps = {
      module: { uri },
      exports,
      require
    };
    registry[uri] = Promise.all(depsNames.map(
      depName => specialDeps[depName] || require(depName)
    )).then(deps => {
      factory(...deps);
      return exports;
    });
  };
}
define(['./workbox-7e5eb42b'], (function (workbox) { 'use strict';

  self.skipWaiting();
  workbox.clientsClaim();
  /**
   * The precacheAndRoute() method efficiently caches and responds to
   * requests for URLs in the manifest.
   * See https://goo.gl/S9QRab
   */
  workbox.precacheAndRoute([{
    "url": "index.html",
    "revision": "cae5fa09d254ea41a6f160bcfe7bcf2f"
  }, {
    "url": "assets/WorkOutletPicker-B8phtrpD.js",
    "revision": null
  }, {
    "url": "assets/wib-CeU2UH6I.js",
    "revision": null
  }, {
    "url": "assets/webauthn-l0sNRNKZ.js",
    "revision": null
  }, {
    "url": "assets/vendor-BUOIucNs.js",
    "revision": null
  }, {
    "url": "assets/TrainingDetail-BVQZIqhn.js",
    "revision": null
  }, {
    "url": "assets/TestPage-BuWnEfxy.js",
    "revision": null
  }, {
    "url": "assets/ScoreButtons-CidBMMBA.js",
    "revision": null
  }, {
    "url": "assets/scanner-ca9zSWah.js",
    "revision": null
  }, {
    "url": "assets/Sales-BDNjMoAr.js",
    "revision": null
  }, {
    "url": "assets/react-vendor-CqaKXY98.js",
    "revision": null
  }, {
    "url": "assets/Progress-CAJeQZ70.js",
    "revision": null
  }, {
    "url": "assets/PeriodPicker-BELyXPpt.js",
    "revision": null
  }, {
    "url": "assets/OjtObserve-0QQt2DsE.js",
    "revision": null
  }, {
    "url": "assets/MentorScore-ByXRRQ7z.js",
    "revision": null
  }, {
    "url": "assets/MentorBatch-BvEC46Xq.js",
    "revision": null
  }, {
    "url": "assets/index-Oq6_Ov5b.js",
    "revision": null
  }, {
    "url": "assets/index-jSph8kVy.js",
    "revision": null
  }, {
    "url": "assets/index-DvabSElp.js",
    "revision": null
  }, {
    "url": "assets/index-DR8AksZp.js",
    "revision": null
  }, {
    "url": "assets/index-DOroVULr.js",
    "revision": null
  }, {
    "url": "assets/index-DE5TxQij.js",
    "revision": null
  }, {
    "url": "assets/index-D7_H5sxM.js",
    "revision": null
  }, {
    "url": "assets/index-CgtKADqa.js",
    "revision": null
  }, {
    "url": "assets/index-BYLuPPtf.js",
    "revision": null
  }, {
    "url": "assets/index-BWKFn03G.js",
    "revision": null
  }, {
    "url": "assets/index-BRqQw7Dx.js",
    "revision": null
  }, {
    "url": "assets/index-BLIj7mDJ.css",
    "revision": null
  }, {
    "url": "assets/index-BcVUjOQo.js",
    "revision": null
  }, {
    "url": "assets/index-B1oqklJE.js",
    "revision": null
  }, {
    "url": "assets/index-9RaSjZwO.js",
    "revision": null
  }, {
    "url": "assets/icons-Bn-MMIPU.js",
    "revision": null
  }, {
    "url": "assets/FeedbackPage-D5pkuhNk.js",
    "revision": null
  }, {
    "url": "assets/Employee-DjWaVGH8.js",
    "revision": null
  }, {
    "url": "assets/EditProfile-rJS5rRjO.js",
    "revision": null
  }, {
    "url": "assets/CameraCaptureModal-DIjYoZOr.js",
    "revision": null
  }, {
    "url": "assets/BarcodeScannerModal-XoqA6GFd.js",
    "revision": null
  }, {
    "url": "assets/AnswerReview-Rt8qksSa.js",
    "revision": null
  }, {
    "url": "assets/academyShared-VRSI7PAX.js",
    "revision": null
  }, {
    "url": "apple-touch-icon.png",
    "revision": "8ecca51449f7510fe0f28c70089b66bc"
  }, {
    "url": "favicon.png",
    "revision": "880d1bfe4ffeb1533327a300ec6645b4"
  }, {
    "url": "pwa-192x192.png",
    "revision": "afab75761a95e874019cf1a9b78c7d8a"
  }, {
    "url": "pwa-256x256.png",
    "revision": "0fb752437ef00a4717ecc83aac7cba39"
  }, {
    "url": "pwa-512x512.png",
    "revision": "47938f588f3ee04262c4bcacb9c89f69"
  }, {
    "url": "waschen.png",
    "revision": "7ba5cd299befd55f810b5c18d073ea67"
  }, {
    "url": "waschen.webp",
    "revision": "797f8412af5644d75d854c5387a382b2"
  }, {
    "url": "manifest.webmanifest",
    "revision": "9e3f368762c05e19ffe3bfd5f37ae8ed"
  }], {});
  workbox.cleanupOutdatedCaches();
  workbox.registerRoute(new workbox.NavigationRoute(workbox.createHandlerBoundToURL("index.html"), {
    denylist: [/^\/api/, /^\/uploads/]
  }));

}));
