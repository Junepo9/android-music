package com.junepo.androidmusic.browser

import com.junepo.androidmusic.R

import android.app.Activity
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.view.KeyEvent
import android.view.inputmethod.EditorInfo
import android.webkit.CookieManager
import android.webkit.DownloadListener
import android.webkit.URLUtil
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.ImageButton
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import org.json.JSONObject
import java.net.URLEncoder

class EmbeddedBrowserActivity : Activity() {

    companion object {
        const val EXTRA_START_URL = "start_url"
        const val EXTRA_PROVIDER = "provider"
        const val EXTRA_RESULT_URL = "result_url"
        const val EXTRA_COOKIES = "cookies"
        const val EXTRA_TOKEN = "token"
        const val EXTRA_LOGIN_JSON = "login_json"
        const val CALLBACK_PAGE = "https://junepo9.github.io/android-music/oauth/callback.html"
        const val SEARCH_ENGINE_URL = "https://www.google.com/search?q="
        const val MOBILE_CHROME_UA = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"
        const val SPOTIFY_CLIENT_TOKEN_BODY = "{\"client_data\":{\"client_version\":\"1.2.40.145.g0d0c5b3a\",\"client_id\":\"d8a5ed958d274c2e8ee717e6a4b097cd\",\"js_sdk_data\":{\"device_brand\":\"unknown\",\"device_model\":\"unknown\",\"os\":\"windows\",\"os_version\":\"NT 10.0\"}}}"
    }

    private lateinit var webView: WebView
    private lateinit var urlBar: EditText
    private lateinit var progress: ProgressBar
    private lateinit var btnBack: ImageButton
    private lateinit var btnForward: ImageButton

    private var provider: String = ""
    private var finished: Boolean = false
    private var spotifyHandled: Boolean = false
    private var spotifyRetries: Int = 0
    private val timeoutHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private val retryHandler = android.os.Handler(android.os.Looper.getMainLooper())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_embedded_browser)

        webView = findViewById(R.id.webview)
        urlBar = findViewById(R.id.url_bar)
        progress = findViewById(R.id.progress)
        btnBack = findViewById(R.id.btn_back)
        btnForward = findViewById(R.id.btn_forward)
        val btnRefresh: ImageButton = findViewById(R.id.btn_refresh)
        val btnGo: Button = findViewById(R.id.btn_go)
        val signInLabel: TextView = findViewById(R.id.sign_in_label)
        signInLabel.text = "Sign in"

        provider = intent.getStringExtra(EXTRA_PROVIDER) ?: ""

        val settings: WebSettings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        settings.builtInZoomControls = true
        settings.displayZoomControls = false
        settings.setSupportZoom(true)
        settings.javaScriptCanOpenWindowsAutomatically = true
        settings.setSupportMultipleWindows(true)
        settings.userAgentString = MOBILE_CHROME_UA
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        settings.allowFileAccess = true
        settings.allowContentAccess = true

        val cm = CookieManager.getInstance()
        cm.setAcceptCookie(true)
        cm.setAcceptThirdPartyCookies(webView, true)

        webView.addJavascriptInterface(object {
            @android.webkit.JavascriptInterface
            fun onSpotifyToken(json: String?) {
                runOnUiThread { handleSpotifyCapturedToken(json) }
            }

            @android.webkit.JavascriptInterface
            fun onSpotifyTokenCaptured(json: String?) {
                runOnUiThread { handleSpotifyCapturedToken(json) }
            }
        }, "AndroidEmbedded")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: android.webkit.WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                if (isOAuthCallback(url)) {
                    finishWithResult(url)
                    return true
                }
                val scheme = request.url.scheme
                if (scheme == "http" || scheme == "https") return false
                return true
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                super.onPageStarted(view, url, favicon)
                if (url == null) return
                val u = Uri.parse(url)
                val host = u.host ?: ""
                // Inject a fetch/XHR hook before Spotify's own scripts run.
                if (host == "open.spotify.com") {
                    injectSpotifyFetchHook()
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (url != null) {
                    if (!urlBar.hasFocus()) urlBar.setText(url)
                    if (isOAuthCallback(url)) { finishWithResult(url); return }
                    tryHandleLoginSuccess(url)
                    detectBlockedUserAgent(url, view)
                }
                btnBack.isEnabled = webView.canGoBack()
                btnForward.isEnabled = webView.canGoForward()
            }

            override fun onReceivedError(view: WebView?, request: android.webkit.WebResourceRequest?, error: android.webkit.WebResourceError?) {
                if (request != null && request.isForMainFrame) {
                    Toast.makeText(this@EmbeddedBrowserActivity, "Page failed to load", Toast.LENGTH_SHORT).show()
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                progress.progress = newProgress
                progress.visibility = if (newProgress >= 100) android.view.View.GONE else android.view.View.VISIBLE
            }

            // Login popups (Spotify/Google consent) must open inside our main WebView
            // so the session and cookies stay in the same flow and never cancel it.
            override fun onCreateWindow(view: WebView?, isDialog: Boolean, isUserGesture: Boolean, resultMsg: android.os.Message?): Boolean {
                if (view == null || resultMsg == null) return false
                try {
                    val popup = WebView(this@EmbeddedBrowserActivity)
                    popup.settings.javaScriptEnabled = true
                    popup.settings.domStorageEnabled = true
                    popup.settings.javaScriptCanOpenWindowsAutomatically = true
                    popup.settings.userAgentString = MOBILE_CHROME_UA
                    CookieManager.getInstance().setAcceptThirdPartyCookies(popup, true)
                    popup.webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(v: WebView?, request: android.webkit.WebResourceRequest?): Boolean {
                            val target = request?.url?.toString() ?: return false
                            try { popup.destroy() } catch (e: Exception) { }
                            if (isOAuthCallback(target)) finishWithResult(target) else loadSmart(target)
                            return true
                        }

                        override fun onPageStarted(v: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                            super.onPageStarted(v, url, favicon)
                            if (!url.isNullOrBlank() && url != "about:blank") {
                                try { popup.destroy() } catch (e: Exception) { }
                                if (isOAuthCallback(url)) finishWithResult(url) else loadSmart(url)
                            }
                        }
                    }
                    val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
                    transport.webView = popup
                    resultMsg.sendToTarget()
                    return true
                } catch (e: Exception) {
                    return false
                }
            }
        }

        webView.setDownloadListener(DownloadListener { url, userAgent, contentDisposition, mimetype, contentLength ->
            try {
                val req = DownloadManager.Request(Uri.parse(url))
                req.setMimeType(mimetype)
                val fileName = URLUtil.guessFileName(url, contentDisposition, mimetype)
                req.setTitle(fileName)
                req.setDescription("Downloading...")
                req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
                val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
                dm.enqueue(req)
                Toast.makeText(this@EmbeddedBrowserActivity, "Downloading $fileName", Toast.LENGTH_SHORT).show()
            } catch (e: Exception) {
                Toast.makeText(this@EmbeddedBrowserActivity, "Download failed", Toast.LENGTH_SHORT).show()
            }
        })

        btnBack.setOnClickListener { if (webView.canGoBack()) webView.goBack() }
        btnForward.setOnClickListener { if (webView.canGoForward()) webView.goForward() }
        btnRefresh.setOnClickListener { webView.reload() }
        btnGo.setOnClickListener { loadSmart(urlBar.text.toString()) }
        urlBar.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_GO) {
                loadSmart(urlBar.text.toString())
                true
            } else false
        }

        timeoutHandler.postDelayed({
            if (!finished) {
                try { setResult(Activity.RESULT_CANCELED) } catch (e: Exception) { }
                finish()
            }
        }, 180000)
        val startUrl = intent.getStringExtra(EXTRA_START_URL)
        if (!startUrl.isNullOrBlank()) loadSmart(startUrl) else loadSmart("https://www.google.com")
    }

    private fun isOAuthCallback(url: String): Boolean {
        return url.startsWith(CALLBACK_PAGE) || url.startsWith("androidmusic://oauth/callback")
    }

    private fun setDiag(key: String, value: String) {
        try { getSharedPreferences("diag", Context.MODE_PRIVATE).edit().putString(key, value).apply() } catch (e: Exception) { }
    }

    private fun tryHandleLoginSuccess(url: String) {
        if (finished) return
        val p = provider.lowercase()
        val u = Uri.parse(url)
        val host = u.host ?: ""
        val path = u.path ?: ""
        if (p == "spotify" || p == "") {
            // Direct navigation to the access-token endpoint.
            if (host == "open.spotify.com" && path.startsWith("/get_access_token")) {
                evaluateSpotifyDirectNavigation()
                return
            }
            // Any loaded open.spotify.com page can hold the token. Never finish on
            // accounts.spotify.com or consent/redirect pages; just wait for open.spotify.com.
            if (host == "open.spotify.com") {
                if (spotifyHandled) return
                tryHandleSpotifyLogin(url)
                return
            }
            if (host.endsWith("spotify.com")) return
        }
        if (p == "google" || p == "") {
            if (host == "music.youtube.com" || host == "www.youtube.com") {
                tryHandleGoogleLogin(url)
                return
            }
        }
    }

    private fun scheduleSpotifyRetry() {
        if (finished) return
        spotifyHandled = false
        if (spotifyRetries >= 40) return
        spotifyRetries++
        retryHandler.postDelayed({
            if (finished) return@postDelayed
            try {
                val host = Uri.parse(webView.url ?: "").host ?: ""
                if (host == "open.spotify.com") {
                    evaluateSpotifyFallback()
                    tryHandleSpotifyLogin(webView.url ?: "")
                } else if (host.endsWith("spotify.com")) {
                    scheduleSpotifyRetry()
                }
            } catch (e: Exception) { }
        }, 2500)
    }

    private fun tryHandleSpotifyLogin(url: String) {
        if (finished) return
        if (spotifyHandled) return
        spotifyHandled = true
        Thread {
            var ok = false
            try {
                CookieManager.getInstance().flush()
                val cookiesOpen = CookieManager.getInstance().getCookie("https://open.spotify.com")
                val cookiesRoot = CookieManager.getInstance().getCookie("https://.spotify.com")
                val cookies = when {
                    !cookiesOpen.isNullOrBlank() && !cookiesRoot.isNullOrBlank() -> cookiesOpen + "; " + cookiesRoot
                    !cookiesOpen.isNullOrBlank() -> cookiesOpen
                    else -> cookiesRoot
                }
                val hasSpDc = !cookies.isNullOrBlank() && cookies.contains("sp_dc=")
                setDiag("lastSpotifyStep", if (hasSpDc) "sp_dc=yes" else "sp_dc=no")
                if (!hasSpDc) {
                    runOnUiThread { scheduleSpotifyRetry() }
                    return@Thread
                }
                val spDcValue = extractCookie(cookies, "sp_dc")

                // Step A: native client token.
                setDiag("lastSpotifyStep", "clienttoken-request")
                var clientToken = fetchSpotifyClientToken(cookies)
                if (clientToken.isNullOrBlank()) {
                    setDiag("lastSpotifyStep", "clienttoken-missing")
                    runOnUiThread { scheduleSpotifyRetry() }
                    return@Thread
                }
                setDiag("lastSpotifyStep", "clienttoken-ok")

                // Step B: native access token (retry once with a fresh client token).
                setDiag("lastSpotifyStep", "access_token-request")
                var httpResult = fetchSpotifyAccessToken(cookies, clientToken)
                if (httpResult.first == 401 || httpResult.first == 403) {
                    val fresh = fetchSpotifyClientToken(cookies)
                    if (!fresh.isNullOrBlank()) {
                        clientToken = fresh
                        httpResult = fetchSpotifyAccessToken(cookies, clientToken)
                    }
                }
                val code = httpResult.first
                val body = httpResult.second
                setDiag("lastSpotifyHttp", code.toString())
                if (code in 200..299 && !body.isNullOrBlank()) {
                    val json = JSONObject(body)
                    val accessToken = json.optString("accessToken", "").ifEmpty { json.optString("access_token", "") }
                    val isAnonymous = json.optBoolean("isAnonymous", false) || json.optBoolean("is_anonymous", false)
                    if (accessToken.isNotBlank() && !isAnonymous) {
                        // Step: validate /v1/me -> 200 + profile id.
                        setDiag("lastSpotifyStep", "me-request")
                        val me = validateSpotifyMe(accessToken)
                        val meCode = me.first
                        val meJson = me.second
                        setDiag("lastSpotifyHttp", meCode.toString())
                        if (meCode == 200 && meJson != null && meJson.optString("id", "").isNotBlank()) {
                            val out = JSONObject()
                            out.put("accessToken", accessToken)
                            out.put("clientId", json.optString("clientId", "").ifEmpty { json.optString("client_id", "") })
                            out.put("clientToken", clientToken)
                            out.put("isAnonymous", false)
                            out.put("expirationTimestampMs", json.optLong("expirationTimestampMs", 0L).let { if (it > 0) it else json.optLong("expiresAt", 0L) })
                            out.put("profileId", meJson.optString("id", ""))
                            out.put("profileName", meJson.optString("display_name", ""))
                            out.put("profileEmail", meJson.optString("email", ""))
                            val images = meJson.optJSONArray("images")
                            if (images != null && images.length() > 0) {
                                val img = images.optJSONObject(0)
                                if (img != null) out.put("profileImage", img.optString("url", ""))
                            }
                            if (spDcValue.isNotBlank()) out.put("sp_dc", spDcValue)
                            out.put("cookies", cookies)
                            setDiag("lastSpotifyStep", "linked")
                            setDiag("lastSpotifyError", "")
                            runOnUiThread {
                                if (!finished) finishWithLogin(provider, out.toString())
                            }
                            ok = true
                        } else {
                            setDiag("lastSpotifyStep", "me-failed")
                            setDiag("lastSpotifyError", if (meCode == 200) "profile id missing" else "HTTP " + meCode)
                        }
                    } else {
                        setDiag("lastSpotifyStep", "access_token-anonymous-or-missing")
                    }
                } else {
                    setDiag("lastSpotifyStep", "access_token-failed")
                    setDiag("lastSpotifyError", "HTTP " + code)
                }
            } catch (e: Exception) {
                setDiag("lastSpotifyStep", "error")
                setDiag("lastSpotifyError", e.message ?: "exception")
            }
            if (!ok) {
                runOnUiThread { scheduleSpotifyRetry() }
            }
        }.start()
    }

    private fun fetchSpotifyClientToken(cookie: String = ""): String? {
        try {
            val con = java.net.URL("https://clienttoken.spotify.com/v1/clienttoken").openConnection() as java.net.HttpURLConnection
            con.requestMethod = "POST"
            con.connectTimeout = 15000
            con.readTimeout = 15000
            con.setRequestProperty("Content-Type", "application/json")
            con.setRequestProperty("Accept", "application/json")
            con.setRequestProperty("User-Agent", MOBILE_CHROME_UA)
            con.setRequestProperty("Origin", "https://open.spotify.com")
            con.setRequestProperty("Referer", "https://open.spotify.com/")
            if (!cookie.isNullOrBlank()) con.setRequestProperty("Cookie", cookie)
            val bytes = SPOTIFY_CLIENT_TOKEN_BODY.toByteArray(Charsets.UTF_8)
            con.doOutput = true
            con.outputStream.use { it.write(bytes) }
            val code = con.responseCode
            setDiag("lastSpotifyHttp", code.toString())
            val stream = if (code in 200..299) con.inputStream else con.errorStream
            val sb = StringBuilder()
            stream?.bufferedReader()?.use { r -> var line = r.readLine(); while (line != null) { sb.append(line); line = r.readLine() } }
            con.disconnect()
            if (code !in 200..299 || sb.length == 0) return null
            val json = JSONObject(sb.toString())
            val granted = json.optJSONObject("granted_token")
            val token = granted?.optString("token", "") ?: ""
            return if (token.isNotBlank()) token else null
        } catch (e: Exception) {
            return null
        }
    }

    private fun fetchSpotifyAccessToken(cookie: String, clientToken: String): Pair<Int, String> {
        try {
            val con = java.net.URL("https://open.spotify.com/get_access_token?reason=transport&productType=web_player").openConnection() as java.net.HttpURLConnection
            con.requestMethod = "GET"
            con.connectTimeout = 20000
            con.readTimeout = 20000
            con.setRequestProperty("Cookie", cookie)
            con.setRequestProperty("User-Agent", MOBILE_CHROME_UA)
            con.setRequestProperty("Accept", "application/json")
            con.setRequestProperty("app-platform", "WebPlayer")
            con.setRequestProperty("origin", "https://open.spotify.com")
            con.setRequestProperty("referer", "https://open.spotify.com/")
            con.setRequestProperty("client-token", clientToken)
            val code = con.responseCode
            val stream = if (code in 200..299) con.inputStream else con.errorStream
            val sb = StringBuilder()
            stream?.bufferedReader()?.use { r -> var line = r.readLine(); while (line != null) { sb.append(line); line = r.readLine() } }
            con.disconnect()
            return Pair(code, sb.toString())
        } catch (e: Exception) {
            return Pair(0, "")
        }
    }

    private fun validateSpotifyMe(accessToken: String): Pair<Int, JSONObject?> {
        try {
            val con = java.net.URL("https://api.spotify.com/v1/me").openConnection() as java.net.HttpURLConnection
            con.requestMethod = "GET"
            con.connectTimeout = 15000
            con.readTimeout = 15000
            con.setRequestProperty("Authorization", "Bearer " + accessToken)
            con.setRequestProperty("Accept", "application/json")
            val code = con.responseCode
            val stream = if (code in 200..299) con.inputStream else con.errorStream
            val sb = StringBuilder()
            stream?.bufferedReader()?.use { r -> var line = r.readLine(); while (line != null) { sb.append(line); line = r.readLine() } }
            con.disconnect()
            if (code !in 200..299 || sb.length == 0) return Pair(code, null)
            return Pair(code, JSONObject(sb.toString()))
        } catch (e: Exception) {
            return Pair(0, null)
        }
    }

    private fun handleSpotifyCapturedToken(json: String?) {
        if (finished || json.isNullOrBlank()) return
        val text = json.trim()
        if (text == "{}" || text == "null") return
        Thread {
            try {
                val data = JSONObject(text)
                val accessToken = data.optString("accessToken", "").ifEmpty { data.optString("access_token", "") }
                if (accessToken.isBlank() || data.optBoolean("isAnonymous", false) || data.optBoolean("is_anonymous", false)) return@Thread
                setDiag("lastSpotifyStep", "captured-token")
                val me = validateSpotifyMe(accessToken)
                val meCode = me.first
                val meJson = me.second
                setDiag("lastSpotifyHttp", meCode.toString())
                if (meCode != 200 || meJson == null || meJson.optString("id", "").isBlank()) {
                    setDiag("lastSpotifyStep", "captured-me-failed")
                    setDiag("lastSpotifyError", if (meCode == 200) "profile id missing" else "HTTP " + meCode)
                    return@Thread
                }
                CookieManager.getInstance().flush()
                val cookies = CookieManager.getInstance().getCookie("https://open.spotify.com") ?: ""
                val spDc = extractCookie(cookies, "sp_dc")
                var clientToken = ""
                if (cookies.isNotBlank()) {
                    val ct = fetchSpotifyClientToken(cookies)
                    if (!ct.isNullOrBlank()) clientToken = ct
                }
                val out = JSONObject()
                out.put("accessToken", accessToken)
                var clientId = data.optString("clientId", "")
                if (clientId.isBlank()) clientId = data.optString("client_id", "")
                if (clientId.isNotBlank()) out.put("clientId", clientId)
                if (clientToken.isNotBlank()) out.put("clientToken", clientToken)
                var exp = data.optLong("expirationTimestampMs", 0L)
                if (exp <= 0L) exp = data.optLong("expiresAt", 0L)
                if (exp > 0L) out.put("expirationTimestampMs", exp)
                out.put("profileId", meJson.optString("id", ""))
                out.put("profileName", meJson.optString("display_name", ""))
                out.put("profileEmail", meJson.optString("email", ""))
                val images = meJson.optJSONArray("images")
                if (images != null && images.length() > 0) {
                    val img = images.optJSONObject(0)
                    if (img != null) out.put("profileImage", img.optString("url", ""))
                }
                if (spDc.isNotBlank()) out.put("sp_dc", spDc)
                if (cookies.isNotBlank()) out.put("cookies", cookies)
                setDiag("lastSpotifyStep", "linked")
                setDiag("lastSpotifyError", "")
                runOnUiThread {
                    if (!finished) finishWithLogin(provider, out.toString())
                }
            } catch (e: Exception) {
                setDiag("lastSpotifyStep", "captured-parse-error")
                setDiag("lastSpotifyError", e.message ?: "parse")
            }
        }.start()
    }

    private fun evaluateSpotifyFallback() {
        if (finished) return
        webView.evaluateJavascript(
            "(function(){if(window.__spHookInstalled)return;window.__spHookInstalled=true;" +
            "function send(t){try{if(window.AndroidEmbedded&&window.AndroidEmbedded.onSpotifyTokenCaptured)window.AndroidEmbedded.onSpotifyTokenCaptured(t);}catch(e){}}" +
            "var origFetch=window.fetch;window.fetch=function(){var a=arguments;return origFetch.apply(this,a).then(function(r){try{var c=r.clone();c.json().then(function(d){if(d&&d.accessToken){send(JSON.stringify(d));}}).catch(function(){});}catch(e){}return r;});};" +
            "var XHR=window.XMLHttpRequest;function patch(xhr){var open=xhr.open;var sendf=xhr.send;xhr.open=function(m,u){this._u=u;return open.apply(this,arguments);};xhr.send=function(){this.addEventListener('load',function(){try{var d=JSON.parse(this.responseText);if(d&&d.accessToken)send(JSON.stringify(d));}catch(e){}});return sendf.apply(this,arguments);};}" +
            "var proto=XHR&&XHR.prototype;if(proto)patch(proto);" +
            "})();",
            null
        )
        webView.evaluateJavascript(
            "(function(){var tries=0;var max=18;function poll(){tries++;try{fetch('/get_access_token?reason=transport&productType=web_player',{credentials:'include',headers:{'accept':'application/json','app-platform':'WebPlayer','origin':'https://open.spotify.com','referer':'https://open.spotify.com/'}}).then(function(r){return r.json();}).then(function(d){if(d&&d.accessToken&&d.isAnonymous!==true){if(window.AndroidEmbedded&&window.AndroidEmbedded.onSpotifyTokenCaptured)window.AndroidEmbedded.onSpotifyTokenCaptured(JSON.stringify(d));}else if(tries<max){setTimeout(poll,700);}else{if(window.AndroidEmbedded&&window.AndroidEmbedded.onSpotifyTokenCaptured)window.AndroidEmbedded.onSpotifyTokenCaptured('{}');}}).catch(function(e){if(tries<max)setTimeout(poll,700);else if(window.AndroidEmbedded&&window.AndroidEmbedded.onSpotifyTokenCaptured)window.AndroidEmbedded.onSpotifyTokenCaptured('{}');});}catch(e){if(tries<max)setTimeout(poll,700);}}poll();})();",
            null
        )
    }

    private fun injectSpotifyFetchHook() {
        if (finished) return
        webView.evaluateJavascript(
            "(function(){if(window.__spHookInstalled)return;window.__spHookInstalled=true;" +
            "function send(t){try{if(window.AndroidEmbedded&&window.AndroidEmbedded.onSpotifyTokenCaptured)window.AndroidEmbedded.onSpotifyTokenCaptured(t);}catch(e){}}" +
            "var origFetch=window.fetch;window.fetch=function(){var a=arguments;return origFetch.apply(this,a).then(function(r){try{var c=r.clone();c.json().then(function(d){if(d&&d.accessToken){send(JSON.stringify(d));}}).catch(function(){});}catch(e){}return r;});};" +
            "var XHR=window.XMLHttpRequest;function patch(xhr){var open=xhr.open;var sendf=xhr.send;xhr.open=function(m,u){this._u=u;return open.apply(this,arguments);};xhr.send=function(){this.addEventListener('load',function(){try{var d=JSON.parse(this.responseText);if(d&&d.accessToken)send(JSON.stringify(d));}catch(e){}});return sendf.apply(this,arguments);};}" +
            "var proto=XHR&&XHR.prototype;if(proto)patch(proto);" +
            "})();",
            null
        )
    }

    private fun evaluateSpotifyDirectNavigation() {
        if (finished) return
        webView.evaluateJavascript(
            "(function(){try{var t=document.body?document.body.innerText:'';if(t&&window.AndroidEmbedded&&window.AndroidEmbedded.onSpotifyTokenCaptured)window.AndroidEmbedded.onSpotifyTokenCaptured(t);}catch(e){}})();",
            null
        )
    }

    private fun tryHandleGoogleLogin(url: String) {
        if (finished) return
        val u = Uri.parse(url)
        val host = u.host ?: ""
        if (host != "music.youtube.com" && host != "www.youtube.com") return
        Thread {
            try {
                CookieManager.getInstance().flush()
                val cookies = CookieManager.getInstance().getCookie("https://music.youtube.com")
                    ?: CookieManager.getInstance().getCookie("https://www.youtube.com")
                    ?: ""
                val hasSapisid = cookies.contains("SAPISID=") || cookies.contains("__Secure-3PAPISID=") || cookies.contains("__Secure-1PAPISID=")
                val hasLoginInfo = cookies.contains("LOGIN_INFO=")
                setDiag("lastGoogleStep", "cookies-check")
                if (!hasSapisid || !hasLoginInfo) {
                    setDiag("lastGoogleStep", "cookies-missing")
                    setDiag("lastGoogleError", "missing SAPISID or LOGIN_INFO")
                    return@Thread
                }
                setDiag("lastGoogleStep", "cookies-set")
                val accountJson = fetchYouTubeAccountMenu(cookies)
                if (accountJson != null) {
                    setDiag("lastGoogleStep", "validated")
                    setDiag("lastGoogleError", "")
                    runOnUiThread {
                        if (!finished) finishWithLogin("google", null)
                    }
                } else {
                    setDiag("lastGoogleStep", "validation-failed")
                    setDiag("lastGoogleError", "account_menu not 200")
                }
            } catch (e: Exception) {
                setDiag("lastGoogleStep", "error")
                setDiag("lastGoogleError", e.message ?: "exception")
            }
        }.start()
    }

    private fun fetchYouTubeAccountMenu(cookies: String): String? {
        try {
            val sapisid = extractCookie(cookies, "SAPISID").ifEmpty { extractCookie(cookies, "__Secure-3PAPISID") }.ifEmpty { extractCookie(cookies, "__Secure-1PAPISID") }
            if (sapisid.isBlank()) return null
            val ts = System.currentTimeMillis() / 1000L
            val toHash = "$ts $sapisid https://music.youtube.com"
            val sha1 = sha1Hex(toHash)
            val auth = "SAPISIDHASH ${ts}_$sha1"
            val body = "{\"context\":{\"client\":{\"clientName\":\"WEB_REMIX\",\"clientVersion\":\"1.20261213.16.00\",\"hl\":\"en\",\"gl\":\"US\"},\"user\":{\"lockedSafetyMode\":false}}}"
            val con = java.net.URL("https://music.youtube.com/youtubei/v1/account/account_menu?prettyPrint=false").openConnection() as java.net.HttpURLConnection
            con.requestMethod = "POST"
            con.doOutput = true
            con.connectTimeout = 20000
            con.readTimeout = 20000
            con.setRequestProperty("Content-Type", "application/json")
            con.setRequestProperty("Cookie", cookies)
            con.setRequestProperty("Authorization", auth)
            con.setRequestProperty("X-Goog-AuthUser", "0")
            con.setRequestProperty("Origin", "https://music.youtube.com")
            con.setRequestProperty("Referer", "https://music.youtube.com/")
            con.setRequestProperty("X-YouTube-Client-Name", "67")
            con.setRequestProperty("X-YouTube-Client-Version", "1.20261213.16.00")
            val bytes = body.toByteArray(Charsets.UTF_8)
            con.outputStream.use { it.write(bytes) }
            val code = con.responseCode
            val stream = if (code in 200..299) con.inputStream else con.errorStream
            val sb = StringBuilder()
            stream?.bufferedReader()?.use { r -> var line = r.readLine(); while (line != null) { sb.append(line); line = r.readLine() } }
            con.disconnect()
            if (code !in 200..299 || sb.length == 0) return null
            val json = JSONObject(sb.toString())
            if (json.has("error")) return null
            return sb.toString()
        } catch (e: Exception) {
            return null
        }
    }

    private fun detectBlockedUserAgent(url: String, view: WebView?) {
        if (!url.contains("accounts.google") && !url.contains("consent.google")) return
        view?.evaluateJavascript("(function(){return (document.body && document.body.innerText) || '';})()") { value ->
            val text = value?.replace("\"", "") ?: ""
            if (text.contains("may not be secure") || text.contains("disallowed_useragent") || text.contains("This browser or app")) {
                setDiag("lastGoogleStep", "google_blocked_useragent")
                setDiag("lastGoogleError", "google_blocked_useragent")
            }
        }
    }

    private fun extractCookie(cookies: String, name: String): String {
        val parts = cookies.split(";")
        for (part in parts) {
            val t = part.trim()
            if (t.lowercase().startsWith(name.lowercase() + "=")) {
                return t.substring(name.length + 1).trim()
            }
        }
        return ""
    }

    private fun finishWithLogin(prov: String, tokenJson: String?) {
        if (finished) return
        finished = true
        val data = Intent()
        data.putExtra(EXTRA_PROVIDER, prov)
        try { data.putExtra(EXTRA_RESULT_URL, webView.url ?: "") } catch (e: Exception) { }
        try { CookieManager.getInstance().flush() } catch (e: Exception) { }
        try {
            val host = if (prov == "spotify") "https://open.spotify.com" else "https://music.youtube.com"
            val c = CookieManager.getInstance().getCookie(host)
            if (!c.isNullOrBlank()) data.putExtra(EXTRA_COOKIES, c)
            if (prov == "google") {
                val c2 = CookieManager.getInstance().getCookie("https://www.youtube.com")
                if (!c2.isNullOrBlank()) data.putExtra(EXTRA_COOKIES, (data.getStringExtra(EXTRA_COOKIES) ?: "") + "; " + c2)
            }
        } catch (e: Exception) { }
        if (tokenJson != null) {
            try { data.putExtra(EXTRA_LOGIN_JSON, tokenJson) } catch (e: Exception) { }
            try {
                val o = JSONObject(tokenJson)
                var at = o.optString("accessToken", "")
                if (at.isBlank()) at = o.optString("access_token", "")
                if (at.isNotBlank()) data.putExtra(EXTRA_TOKEN, at)
                var cid = o.optString("clientId", "")
                if (cid.isNotBlank()) data.putExtra("client_id", cid)
                var exp = o.optLong("expirationTimestampMs", 0L)
                if (exp <= 0) {
                    val expiresIn = o.optLong("expiresIn", 0L)
                    if (expiresIn > 0) exp = System.currentTimeMillis() + expiresIn * 1000L
                }
                if (exp > 0) data.putExtra("expires_at", exp)
                val spDc = o.optString("sp_dc", "")
                if (spDc.isNotBlank()) data.putExtra("sp_dc", spDc)
                val spKey = o.optString("sp_key", "")
                if (spKey.isNotBlank()) data.putExtra("sp_key", spKey)
                val clientToken = o.optString("clientToken", "")
                if (clientToken.isNotBlank()) data.putExtra("client_token", clientToken)
            } catch (e: Exception) { }
        }
        setResult(RESULT_OK, data)
        finish()
    }

    private fun finishWithResult(url: String) {
        if (finished) return
        finished = true
        val data = Intent()
        data.putExtra(EXTRA_RESULT_URL, url)
        setResult(RESULT_OK, data)
        finish()
    }

    private fun sha1Hex(input: String): String {
        try {
            val md = java.security.MessageDigest.getInstance("SHA-1")
            val d = md.digest((input ?: "").toByteArray(Charsets.UTF_8))
            val sb = StringBuilder()
            for (x in d) sb.append(String.format("%02x", x))
            return sb.toString()
        } catch (e: Exception) {
            return ""
        }
    }

    private fun loadSmart(input: String) {
        var q = input.trim()
        if (q.isEmpty()) return
        if (!q.contains("://")) {
            if (q.contains(".") && !q.contains(" ")) q = "https://$q" else q = SEARCH_ENGINE_URL + URLEncoder.encode(q, "UTF-8")
        }
        webView.loadUrl(q)
        urlBar.setText(q)
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_BACK && webView.canGoBack()) {
            webView.goBack()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onBackPressed() {
        if (webView.canGoBack()) webView.goBack()
        else {
            if (!finished) {
                try { setResult(Activity.RESULT_CANCELED) } catch (e: Exception) { }
                finished = true
            }
            super.onBackPressed()
        }
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
    }

    override fun onPause() {
        webView.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        try { timeoutHandler.removeCallbacksAndMessages(null) } catch (e: Exception) { }
        try { retryHandler.removeCallbacksAndMessages(null) } catch (e: Exception) { }
        try { webView.destroy() } catch (e: Exception) { }
        super.onDestroy()
    }
}