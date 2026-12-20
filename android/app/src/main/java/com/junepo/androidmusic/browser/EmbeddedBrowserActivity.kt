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
    }

    private lateinit var webView: WebView
    private lateinit var urlBar: EditText
    private lateinit var progress: ProgressBar
    private lateinit var btnBack: ImageButton
    private lateinit var btnForward: ImageButton

    private var provider: String = ""
    private var finished: Boolean = false
    private val timeoutHandler = android.os.Handler(android.os.Looper.getMainLooper())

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
        // Use a mobile Chrome user agent without "wv" so providers do not block embedded login.
        settings.userAgentString = MOBILE_CHROME_UA

        val cm = CookieManager.getInstance()
        cm.setAcceptCookie(true)
        cm.setAcceptThirdPartyCookies(webView, true)

        // Bridge used to receive the Spotify access token extracted from the page.
        webView.addJavascriptInterface(object {
            @android.webkit.JavascriptInterface
            fun onSpotifyToken(json: String?) {
                runOnUiThread {
                    finishWithLogin(provider, json)
                }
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

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (url != null) {
                    if (!urlBar.hasFocus()) urlBar.setText(url)
                    if (isOAuthCallback(url)) { finishWithResult(url); return }
                    tryHandleLoginSuccess(url)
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
        }, 90000)
        val startUrl = intent.getStringExtra(EXTRA_START_URL)
        if (!startUrl.isNullOrBlank()) loadSmart(startUrl) else loadSmart("https://www.google.com")
    }

    private fun isOAuthCallback(url: String): Boolean {
        return url.startsWith(CALLBACK_PAGE) || url.startsWith("androidmusic://oauth/callback")
    }

    private var spotifyHandled: Boolean = false

    private fun tryHandleLoginSuccess(url: String) {
        if (finished) return
        val p = provider.lowercase()
        if (p == "spotify" || p == "") {
            val u = android.net.Uri.parse(url)
            val host = u.host ?: ""
            val path = u.path ?: ""
            if (host == "open.spotify.com" && (path == "/" || path == "/webplayer" || path.startsWith("/intl-") || path == "")) {
                if (spotifyHandled) return
                spotifyHandled = true
                // Flush cookies before reading them.
                try { CookieManager.getInstance().flush() } catch (e: Exception) { }
                val cookies = CookieManager.getInstance().getCookie("https://open.spotify.com")
                val hasSpDc = !cookies.isNullOrBlank() && cookies.contains("sp_dc=")
                if (!hasSpDc) {
                    spotifyHandled = false
                    evaluateSpotifyFallback()
                    return
                }
                // Prefer a native request with a mobile Chrome user agent.
                Thread {
                    var ok = false
                    try {
                        val con = (java.net.URL("https://open.spotify.com/get_access_token?reason=transport&productType=web_player").openConnection() as java.net.HttpURLConnection)
                        con.requestMethod = "GET"
                        con.connectTimeout = 20000
                        con.readTimeout = 20000
                        con.setRequestProperty("Cookie", cookies)
                        con.setRequestProperty("User-Agent", MOBILE_CHROME_UA)
                        con.setRequestProperty("Accept", "application/json")
                        con.setRequestProperty("app-platform", "WebPlayer")
                        con.setRequestProperty("origin", "https://open.spotify.com")
                        con.setRequestProperty("referer", "https://open.spotify.com/")
                        val code = con.responseCode
                        try { getSharedPreferences("diag", Context.MODE_PRIVATE).edit().putString("lastSpotifyHttp", code.toString()).apply() } catch (e: Exception) { }
                        val stream = if (code in 200..299) con.inputStream else con.errorStream
                        val sb = StringBuilder()
                        stream?.bufferedReader()?.use { r -> var line = r.readLine(); while (line != null) { sb.append(line); line = r.readLine() } }
                        con.disconnect()
                        if (code in 200..299 && sb.length > 0) {
                            val json = org.json.JSONObject(sb.toString())
                            val accessToken = json.optString("accessToken", "")
                            val isAnonymous = json.optBoolean("isAnonymous", false)
                            if (accessToken.isNotBlank() && !isAnonymous) {
                                runOnUiThread {
                                    if (!finished) finishWithLogin(provider, json.toString())
                                }
                                ok = true
                            }
                        }
                    } catch (e: Exception) { /* fall through to JS fallback */ }
                    if (!ok) {
                        runOnUiThread {
                            if (!finished) {
                                spotifyHandled = false
                                evaluateSpotifyFallback()
                            }
                        }
                    }
                }.start()
                return
            }
            // Do not finish on intermediate accounts.spotify.com URLs.
            if (url.contains("accounts.spotify.com")) return
        }
        if (p == "google" || p == "") {
            if (url.contains("music.youtube.com")) {
                finishWithLogin("google", null)
                return
            }
        }
    }

    private fun evaluateSpotifyFallback() {
        if (finished) return
        webView.evaluateJavascript(
            "(function(){var tries=0;var max=18;function poll(){tries++;try{fetch('/get_access_token?reason=transport&productType=web_player',{credentials:'include',headers:{'accept':'application/json','app-platform':'WebPlayer','origin':'https://open.spotify.com','referer':'https://open.spotify.com/'}}).then(function(r){return r.json();}).then(function(d){if(d&&d.accessToken&&d.isAnonymous!==true){if(window.AndroidEmbedded&&window.AndroidEmbedded.onSpotifyToken)window.AndroidEmbedded.onSpotifyToken(JSON.stringify(d));}else if(tries<max){setTimeout(poll,700);}else{if(window.AndroidEmbedded&&window.AndroidEmbedded.onSpotifyToken)window.AndroidEmbedded.onSpotifyToken('{}');}}).catch(function(e){if(tries<max)setTimeout(poll,700);else if(window.AndroidEmbedded&&window.AndroidEmbedded.onSpotifyToken)window.AndroidEmbedded.onSpotifyToken('{}');});}catch(e){if(tries<max)setTimeout(poll,700);}}poll();})();",
            null
        )
    }

    private fun finishWithLogin(prov: String, tokenJson: String?) {
        if (finished) return
        finished = true
        val data = Intent()
        data.putExtra(EXTRA_PROVIDER, prov)
        try { data.putExtra(EXTRA_RESULT_URL, webView.url ?: "") } catch (e: Exception) { }
        // Flush cookies first.
        try { CookieManager.getInstance().flush() } catch (e: Exception) { }
        // Cookies
        try {
            val host = if (prov == "spotify") "https://open.spotify.com" else "https://music.youtube.com"
            val c = CookieManager.getInstance().getCookie(host)
            if (!c.isNullOrBlank()) data.putExtra(EXTRA_COOKIES, c)
            if (prov == "google") {
                val c2 = CookieManager.getInstance().getCookie("https://www.youtube.com")
                if (!c2.isNullOrBlank()) data.putExtra(EXTRA_COOKIES, (data.getStringExtra(EXTRA_COOKIES) ?: "") + "; " + c2)
            }
        } catch (e: Exception) { }
        // Token / login json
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
        try { webView.destroy() } catch (e: Exception) { }
        super.onDestroy()
    }
}
