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
import android.widget.Toast
import java.net.URLEncoder

class EmbeddedBrowserActivity : Activity() {

    companion object {
        const val EXTRA_START_URL = "start_url"
        const val EXTRA_RETURN_CALLBACK = "return_callback"
        const val EXTRA_RESULT_URL = "result_url"
        const val CALLBACK_PAGE = "https://junepo9.github.io/android-music/oauth/callback.html"
        const val SEARCH_ENGINE_URL = "https://www.google.com/search?q="
    }

    private lateinit var webView: WebView
    private lateinit var urlBar: EditText
    private lateinit var progress: ProgressBar
    private lateinit var btnBack: ImageButton
    private lateinit var btnForward: ImageButton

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

        val settings: WebSettings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        settings.builtInZoomControls = true
        settings.displayZoomControls = false
        settings.setSupportZoom(true)

        val cm = CookieManager.getInstance()
        cm.setAcceptCookie(true)
        cm.setAcceptThirdPartyCookies(webView, true)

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
                    if (isOAuthCallback(url)) finishWithResult(url)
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

        val startUrl = intent.getStringExtra(EXTRA_START_URL)
        if (!startUrl.isNullOrBlank()) loadSmart(startUrl) else loadSmart("https://www.google.com")
    }

    private fun isOAuthCallback(url: String): Boolean {
        return url.startsWith(CALLBACK_PAGE) || url.startsWith("androidmusic://oauth/callback")
    }

    private fun finishWithResult(url: String) {
        val data = Intent()
        data.putExtra(EXTRA_RESULT_URL, url)
        setResult(RESULT_OK, data)
        finish()
    }

    private fun loadSmart(input: String) {
        val raw = input.trim()
        if (raw.isEmpty()) return
        val finalUrl = when {
            raw.startsWith("http://") || raw.startsWith("https://") -> raw
            raw.startsWith("localhost") -> "http://$raw"
            raw.matches(Regex("^\\d{1,3}(\\.\\d{1,3}){3}.*")) -> "http://$raw"
            raw.contains(" ") -> SEARCH_ENGINE_URL + URLEncoder.encode(raw, "UTF-8")
            raw.contains(".") -> "https://$raw"
            else -> SEARCH_ENGINE_URL + URLEncoder.encode(raw, "UTF-8")
        }
        webView.loadUrl(finalUrl)
        if (!urlBar.hasFocus()) urlBar.setText(finalUrl)
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_BACK && webView.canGoBack()) {
            webView.goBack()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onBackPressed() {
        if (webView.canGoBack()) webView.goBack() else super.onBackPressed()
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
        try { webView.destroy() } catch (e: Exception) { }
        super.onDestroy()
    }
}
