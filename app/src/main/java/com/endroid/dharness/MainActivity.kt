package com.endroid.dharness

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ProgressBar
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import java.util.concurrent.Executors
import kotlin.math.abs

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var progress: ProgressBar
    private lateinit var fab: View
    private lateinit var fabDot: View
    private lateinit var rootLayout: FrameLayout
    private var popupWebView: WebView? = null
    private var popupContainer: FrameLayout? = null
    private lateinit var prefs: android.content.SharedPreferences
    private var desktopMode = false
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private val startUrl = "https://chat.deepseek.com/"
    private val handler = android.os.Handler(android.os.Looper.getMainLooper())
    private val injectRunnable = Runnable { injectShim(force = false) }
    private var webViewDead = false
    private var bridge: HarnessBridge? = null

    private val fileChooser = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        filePathCallback?.onReceiveValue(uris)
        filePathCallback = null
    }

    private val settingsLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) {
        applySettingsFromPrefs()
        if (prefs.getBoolean("pending_reload", false)) {
            prefs.edit().putBoolean("pending_reload", false).apply()
            webView.reload()
        }
        if (prefs.getBoolean("pending_inject", false)) {
            prefs.edit().putBoolean("pending_inject", false).apply()
            injectShim(force = true)
        }
        if (prefs.getBoolean("pending_clear_cache", false)) {
            prefs.edit().putBoolean("pending_clear_cache", false).apply()
            webView.clearCache(true)
            webView.reload()
        }
        if (prefs.getBoolean("pending_clear_fs", false)) {
            prefs.edit().putBoolean("pending_clear_fs", false).apply()
            try {
                val fs = java.io.File(filesDir, "harness_fs")
                if (fs.exists()) fs.deleteRecursively()
                fs.mkdirs()
                android.widget.Toast.makeText(this, "Native FS cleared", android.widget.Toast.LENGTH_SHORT).show()
            } catch (e: Exception) {
                android.widget.Toast.makeText(this, "FS clear failed: ${e.message}", android.widget.Toast.LENGTH_SHORT).show()
            }
        }
        if (prefs.getBoolean("pending_send_instructions", false)) {
            prefs.edit().putBoolean("pending_send_instructions", false).apply()
            webView.postDelayed({ sendToolInstructions() }, 600)
        }
    }

    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).let {
            it.hide(WindowInsetsCompat.Type.statusBars())
            it.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
        SecureStore.migrateKeysIfNeeded(this)
        setContentView(R.layout.activity_main)

        prefs = getSharedPreferences("dharness_settings", MODE_PRIVATE)
        desktopMode = prefs.getBoolean("desktop", false)

        // Location is optional (geo.get). Ask once; a denial is respected on later launches.
        if (!prefs.getBoolean("location_asked", false)) {
            prefs.edit().putBoolean("location_asked", true).apply()
            val need = arrayOf(
                android.Manifest.permission.ACCESS_COARSE_LOCATION,
                android.Manifest.permission.ACCESS_FINE_LOCATION
            ).filter {
                androidx.core.content.ContextCompat.checkSelfPermission(this, it) !=
                    android.content.pm.PackageManager.PERMISSION_GRANTED
            }
            if (need.isNotEmpty()) {
                androidx.core.app.ActivityCompat.requestPermissions(this, need.toTypedArray(), 42)
            }
        }

        // Warm the injection payload off the main thread so the first page load does not stall.
        Thread { injectPayload }.apply { isDaemon = true }.start()

        rootLayout = findViewById(R.id.root)
        webView = findViewById(R.id.webView)
        progress = findViewById(R.id.progress)
        fab = findViewById(R.id.fab)
        fabDot = findViewById(R.id.fabDot)

        // Keep FAB clear of gesture/nav insets
        ViewCompat.setOnApplyWindowInsetsListener(fab) { v, insets ->
            val nav = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            (v.layoutParams as FrameLayout.LayoutParams).bottomMargin = nav.bottom + 8
            v.requestLayout()
            insets
        }

        // Keyboard: pad root so composer stays above IME (better-deepseek style)
        ViewCompat.setOnApplyWindowInsetsListener(rootLayout) { v, insets ->
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            // Only lift for keyboard; status bar stays immersive
            v.setPadding(0, 0, 0, ime.bottom)
            insets
        }

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)

        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            cacheMode = WebSettings.LOAD_DEFAULT
            javaScriptCanOpenWindowsAutomatically = true
            setSupportMultipleWindows(true)
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
            textZoom = prefs.getInt("text_zoom", 100).coerceIn(80, 150)
            userAgentString = buildUa()

            useWideViewPort = true
            loadWithOverviewMode = true
            setNeedInitialFocus(false)
        }

        // Hardware acceleration for smooth scrolling
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null)

        // Follow system dark/light inside WebView when supported
        try {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.FORCE_DARK)) {
                val night = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
                    android.content.res.Configuration.UI_MODE_NIGHT_YES
                WebSettingsCompat.setForceDark(
                    webView.settings,
                    if (night) WebSettingsCompat.FORCE_DARK_ON else WebSettingsCompat.FORCE_DARK_OFF
                )
            }
            if (WebViewFeature.isFeatureSupported(WebViewFeature.FORCE_DARK_STRATEGY)) {
                WebSettingsCompat.setForceDarkStrategy(
                    webView.settings,
                    WebSettingsCompat.DARK_STRATEGY_WEB_THEME_DARKENING_ONLY
                )
            }
        } catch (_: Exception) { }
        bridge = HarnessBridge(this, webView)
        webView.addJavascriptInterface(bridge!!, "DHarness")

        webView.webViewClient = object : WebViewClient() {
            override fun onRenderProcessGone(
                view: WebView?,
                detail: android.webkit.RenderProcessGoneDetail?
            ): Boolean {
                // The renderer crashed or was killed. Returning false would kill the whole app;
                // tear the dead WebView down and rebuild the activity instead.
                android.util.Log.w("DHarness", "render process gone, crashed=${detail?.didCrash()}")
                webViewDead = true
                handler.removeCallbacksAndMessages(null)
                (view?.parent as? ViewGroup)?.removeView(view)
                try { view?.destroy() } catch (_: Exception) { }
                if (!isFinishing && !isDestroyed) recreate()
                return true
            }

            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val uri = request?.url ?: return false
                if (LinkRouting.shouldOpenExternally(uri)) {
                    return openExternalUrl(uri)
                }
                return false
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                progress.visibility = View.VISIBLE
                setFabStatus("#4AF")
                // A new navigation makes any queued injection for the old page stale.
                handler.removeCallbacks(injectRunnable)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                // Quiet update check once per process
                if (!updateCheckedThisProcess) {
                    updateCheckedThisProcess = true
                    checkForUpdates(false)
                }
                progress.visibility = View.GONE
                setFabStatus("#4DB")
                if (prefs.getBoolean("auto_inject", true)) {
                    // SPA: inject after the DOM settles; later passes catch late React renders.
                    // The script skips work when the shim is already live, so retries are cheap.
                    handler.removeCallbacks(injectRunnable)
                    for (delay in INJECT_DELAYS_MS) handler.postDelayed(injectRunnable, delay)
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                progress.progress = newProgress
                progress.visibility = if (newProgress in 1..99) View.VISIBLE else View.GONE
            }

            override fun onGeolocationPermissionsShowPrompt(
                origin: String?,
                callback: GeolocationPermissions.Callback?
            ) {
                // Only the chat site itself may read location; other frames get a denial.
                callback?.invoke(origin, isTrustedOrigin(origin), false)
            }

            override fun onPermissionRequest(request: PermissionRequest?) {
                request ?: return
                if (isTrustedOrigin(request.origin?.toString())) request.grant(request.resources)
                else request.deny()
            }

            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: android.os.Message?
            ): Boolean {
                if (resultMsg == null) return false
                val popup = WebView(this@MainActivity).apply {
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    settings.userAgentString = buildUa()
                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(
                            v: WebView?,
                            request: WebResourceRequest?
                        ): Boolean {
                            val uri = request?.url ?: return false
                            if (LinkRouting.shouldCapturePopupInApp(uri)) return false
                            if (LinkRouting.shouldOpenExternally(uri)) {
                                openExternalUrl(uri)
                                closePopup()
                                return true
                            }
                            return false
                        }
                    }
                    webChromeClient = object : WebChromeClient() {
                        override fun onCloseWindow(window: WebView?) {
                            closePopup()
                        }
                    }
                }
                attachPopup(popup)
                val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
                transport.webView = popup
                resultMsg.sendToTarget()
                return true
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback
                val intent = fileChooserParams?.createIntent()
                    ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                        type = "*/*"
                        addCategory(Intent.CATEGORY_OPENABLE)
                    }
                return try {
                    fileChooser.launch(intent)
                    true
                } catch (_: Exception) {
                    this@MainActivity.filePathCallback = null
                    false
                }
            }
        }

        setupDraggableFab()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (popupWebView != null) {
                    closePopup()
                    return
                }
                if (webView.canGoBack()) webView.goBack() else finish()
            }
        })

        if (savedInstanceState != null) webView.restoreState(savedInstanceState)
        else webView.loadUrl(startUrl)
    }

    private fun buildUa(): String {
        val base = WebSettings.getDefaultUserAgent(this)
        return if (desktopMode) UserAgentHelper.desktopLike(base)
        else UserAgentHelper.chromeLikeMobile(base)
    }

    private fun openExternalUrl(uri: android.net.Uri): Boolean {
        return try {
            startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun closePopup() {
        val popup = popupWebView ?: return
        popupWebView = null
        popupContainer?.let { c ->
            c.removeView(popup)
            rootLayout.removeView(c)
        }
        popupContainer = null
        try { popup.destroy() } catch (_: Exception) { }
    }

    private fun attachPopup(popup: WebView) {
        closePopup()
        val container = FrameLayout(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(0xFF000000.toInt())
            addView(
                popup,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            )
        }
        popupContainer = container
        popupWebView = popup
        rootLayout.addView(container)
    }

    private fun applySettingsFromPrefs() {
        desktopMode = prefs.getBoolean("desktop", false)
        webView.settings.userAgentString = buildUa()
        webView.settings.textZoom = prefs.getInt("text_zoom", 100).coerceIn(80, 150)
    }

    private fun setFabStatus(colorHex: String) {
        try {
            val c = android.graphics.Color.parseColor(colorHex)
            (fabDot.background as? android.graphics.drawable.GradientDrawable)?.setColor(c)
                ?: fabDot.setBackgroundColor(c)
        } catch (_: Exception) {
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun setupDraggableFab() {
        var downX = 0f
        var downY = 0f
        var startX = 0f
        var startY = 0f
        var dragging = false
        val touchSlop = 12f

        fab.setOnTouchListener { v, e ->
            val parent = v.parent as ViewGroup
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = e.rawX
                    downY = e.rawY
                    startX = v.x
                    startY = v.y
                    dragging = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = e.rawX - downX
                    val dy = e.rawY - downY
                    if (!dragging && (abs(dx) > touchSlop || abs(dy) > touchSlop)) dragging = true
                    if (dragging) {
                        v.x = (startX + dx).coerceIn(0f, (parent.width - v.width).toFloat())
                        v.y = (startY + dy).coerceIn(0f, (parent.height - v.height).toFloat())
                    }
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    if (!dragging) openSettings()
                    else {
                        // snap horizontal edge
                        val mid = parent.width / 2f
                        v.animate()
                            .x(if (v.x + v.width / 2 < mid) 8f else (parent.width - v.width - 8f))
                            .setDuration(120)
                            .start()
                    }
                    true
                }
                else -> false
            }
        }
    }

    private fun openSettings() {
        settingsLauncher.launch(Intent(this, SettingsActivity::class.java))
    }


    private fun sendToolInstructions() {
        val msg = agentInstructions(false)
        val quoted = org.json.JSONObject.quote(msg)
        // Prefer async shim.send; also force-click send so the message is actually submitted.
        val js = """
            (async function(){
              var t = $quoted;
              try {
                if (window.__DS_TOOL_SHIM__ && typeof window.__DS_TOOL_SHIM__.send === 'function') {
                  var ok = await window.__DS_TOOL_SHIM__.send(t);
                  return ok ? 'sent-shim' : 'shim-fail';
                }
              } catch (e) { /* fall through */ }
              var input = document.querySelector('textarea') ||
                document.querySelector('[contenteditable="true"]');
              if (!input) return 'no-input';
              input.focus();
              var proto = input.tagName === 'TEXTAREA'
                ? HTMLTextAreaElement.prototype
                : HTMLInputElement.prototype;
              var d = Object.getOwnPropertyDescriptor(proto, 'value');
              if (d && d.set) d.set.call(input, t); else if ('value' in input) input.value = t;
              else input.textContent = t;
              input.dispatchEvent(new Event('input', { bubbles: true }));
              input.dispatchEvent(new Event('change', { bubbles: true }));
              await new Promise(function(r){ setTimeout(r, 80); });
              var btn = document.querySelector('div[role="button"][aria-disabled="false"]') ||
                Array.prototype.find.call(document.querySelectorAll('button,[role="button"]'), function(b){
                  var al = (b.getAttribute('aria-label')||'') + ' ' + (b.textContent||'');
                  return /send|submit/i.test(al) && b.getAttribute('aria-disabled') !== 'true';
                });
              if (btn) { btn.click(); return 'sent-click'; }
              input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
              return 'sent-enter';
            })();
        """.trimIndent()
        webView.postDelayed({
            webView.evaluateJavascript(js) { result ->
                android.util.Log.i("DHarness", "sendToolInstructions -> $result")
                val ok = result != null && (
                    result.contains("sent") || result.contains("filled")
                )
                if (!ok) {
                    Toast.makeText(this, "Could not send instructions — open chat first", Toast.LENGTH_SHORT).show()
                } else {
                    Toast.makeText(this, "Tool instructions sent", Toast.LENGTH_SHORT).show()
                }
            }
        }, 400)
    }

    private fun isTrustedOrigin(origin: String?): Boolean {
        val host = try { Uri.parse(origin ?: return false).host } catch (_: Exception) { null }
        return host != null && TRUSTED_HOSTS.any { host == it || host.endsWith(".$it") }
    }

    private fun assetB64(name: String): String =
        assets.open(name).use { android.util.Base64.encodeToString(it.readBytes(), android.util.Base64.NO_WRAP) }

    /** The injection script with all four assets embedded. Built once; assets never change at runtime. */
    private val injectPayload: String by lazy {
        val bridgeB64 = assetB64("native_bridge.js")
        val parseB64 = assetB64("tool_parse.js")
        val uiB64 = assetB64("agent_ui.js")
        val shimB64 = assetB64("shim.js")
        val themeB64 = assetB64("claude_theme.js")
        """
                (function(){
                  function dec(b){
                    try {
                      if (window.atob) {
                        var bin = atob(b);
                        var bytes = new Uint8Array(bin.length);
                        for (var i=0;i<bin.length;i++) bytes[i] = bin.charCodeAt(i);
                        if (window.TextDecoder) return new TextDecoder('utf-8').decode(bytes);
                        var s=''; for (var j=0;j<bytes.length;j++) s+=String.fromCharCode(bytes[j]); return s;
                      }
                    } catch(e) {}
                    return '';
                  }
                  window.__DS_SHIM_CONFIG__ = Object.assign(window.__DS_SHIM_CONFIG__ || {}, {
                    hideFab: true,
                    dedupe: true,
                    nativePreferred: true,
                    sendTimeoutMs: 2500,
                    hideFlashMs: 80,
                    scanThrottleMs: 100,
                    fallbackScanMs: 400
                  });
                  // Skip full re-inject if same stable shim already live (avoids clearing session state)
                  var existing = window.__DS_TOOL_SHIM__;
                  if (existing && existing.version && !window.__DS_FORCE_REINJECT__) {
                    console.log('[D-Harness] shim already live', existing.version);
                    try {
                      if (window.__DH_M3_THEME__ && window.__DH_M3_THEME__.reinject) {
                        window.__DH_M3_THEME__.reinject();
                      } else {
                        (0, eval)(dec('$themeB64'));
                      }
                    } catch(e) { console.error('theme-live', e); }
                    return 'already';
                  }
                  try {
                    if (existing && existing.stop) existing.stop();
                  } catch(e) {}
                  var bridge = dec('$bridgeB64');
                  try { (0, eval)(dec('$uiB64')); } catch(e) { console.error('agent_ui', e); }
                  var shim = dec('$shimB64');
                  try { (0, eval)(dec('$parseB64')); } catch(e) { console.error('tool_parse', e); }
                  try { (0, eval)(bridge); } catch(e) { console.error('bridge', e); }
                  try { (0, eval)(shim); } catch(e) { console.error('shim', e); }
                  try {
                    if (window.__DH_M3_THEME__ && window.__DH_M3_THEME__.reinject) {
                      window.__DH_M3_THEME__.reinject();
                    } else {
                      (0, eval)(dec('$themeB64'));
                    }
                    console.log('[D-Harness] Claude theme applied');
                  } catch(e) { console.error('theme', e); }
                  try {
                    var f = document.getElementById('__ds_shim_fab'); if (f) f.style.display='none';
                    var p = document.getElementById('__ds_shim_panel'); if (p) p.hidden = true;
                  } catch(e) {}
                  try { delete window.__DS_FORCE_REINJECT__; } catch(e) {}
                  try { window.__DH_AUTO_SYS_PROMPT = true; } catch(e) {}
                  var ok = !!(window.__DS_TOOL_SHIM__);
                  console.log('[D-Harness] inject', ok ? 'ok' : 'FAIL', 'v=', window.__DS_TOOL_SHIM__ && window.__DS_TOOL_SHIM__.version, 'theme=m3');
                  return ok ? 'ok' : 'fail';
                })();
        """.trimIndent()
    }

    private val promptJs: String by lazy {
        val quoted = org.json.JSONObject.quote(agentInstructions(false))
        "window.__DH_SYSTEM_PROMPT__=" + quoted + ";" +
            "try{localStorage.setItem('__DH_SYSTEM_PROMPT__'," + quoted + ");}catch(e){}" +
            "window.__DH_AUTO_SYS_PROMPT=true;"
    }

    private fun injectShim(force: Boolean = false) {
        if (isFinishing || isDestroyed) return
        if (force) {
            webView.evaluateJavascript("window.__DS_FORCE_REINJECT__=true;", null)
        }

        try {
            webView.evaluateJavascript(injectPayload) { result ->
                android.util.Log.i("DHarness", "inject result=$result")
                // The shim was already live: its prompt/config were applied by an earlier pass.
                if (result != null && result.contains("already") && !force) return@evaluateJavascript
                webView.evaluateJavascript(promptJs, null)
                handler.postDelayed({ if (!isDestroyed) webView.evaluateJavascript(promptJs, null) }, 1500)

                val dsmlOn = false
                val taskBarOn = prefs.getBoolean("show_task_bar", false)
                val cfgJs = (
                    "try{if(window.__DH_APPLY_SETTINGS__)window.__DH_APPLY_SETTINGS__(" +
                    "{" +
                    "dsmlEnabled:" + dsmlOn + "," +
                    "dsmlPreferred:" + dsmlOn + "," +
                    "showTaskBar:" + taskBarOn +
                    "});" +
                    "window.__DS_SHIM_CONFIG__=Object.assign(window.__DS_SHIM_CONFIG__||{},{dsmlEnabled:" + dsmlOn +
                    ",dsmlPreferred:" + dsmlOn + ",showTaskBar:" + taskBarOn + "});" +
                    "}catch(e){}"
                )
                webView.evaluateJavascript(cfgJs, null)
                handler.postDelayed({ if (!isDestroyed) webView.evaluateJavascript(cfgJs, null) }, 1600)

                handler.postDelayed({
                    if (isDestroyed) return@postDelayed
                    webView.evaluateJavascript(
                        """
                        (async function(){
                          try {
                            if (!window.__DS_TOOL_SHIM__) return 'no-shim';
                            // System prompt is embedded into the user's first send only (no auto message).
                            if (window.__DS_TOOL_SHIM__.ping) {
                              var r = await window.__DS_TOOL_SHIM__.ping();
                              return JSON.stringify(r);
                            }
                            return 'shim-v' + (window.__DS_TOOL_SHIM__.version || '?');
                          } catch(e) { return 'err:'+e; }
                        })();
                        """.trimIndent(),
                        { ping -> android.util.Log.i("DHarness", "ping=$ping") }
                    )
                }, 800)
            }
        } catch (e: Exception) {
            android.util.Log.e("DHarness", "inject failed", e)
        }
    }


    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (!webViewDead) webView.saveState(outState)
    }

    override fun onPause() {
        super.onPause()
        // Keep WebView JS alive while agent tool-chain runs in background
        if (!webViewDead && !AgentService.running) {
            webView.onPause()
        }
        CookieManager.getInstance().flush()
    }

    override fun onResume() {
        super.onResume()
        if (!webViewDead) webView.onResume()
        CookieManager.getInstance().flush()
        WindowInsetsControllerCompat(window, window.decorView).hide(WindowInsetsCompat.Type.statusBars())
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        bridge?.shutdown()
        // Unblock a pending <input type=file> so the page does not wait forever.
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null
        closePopup()
        CookieManager.getInstance().flush()
        if (!webViewDead) {
            (webView.parent as? ViewGroup)?.removeView(webView)
            webView.removeJavascriptInterface("DHarness")
            webView.destroy()
        }
        super.onDestroy()
    }

    fun checkForUpdates(interactive: Boolean) {
        val installed = try {
            packageManager.getPackageInfo(packageName, 0).versionName ?: "0"
        } catch (_: Exception) { "0" }
        UPDATE_EXECUTOR.execute {
            val info = UpdateChecker.fetchLatest()
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                if (info == null) {
                    if (interactive) Toast.makeText(this, "Update check failed", Toast.LENGTH_SHORT).show()
                    return@runOnUiThread
                }
                if (!UpdateChecker.isNewer(info.tag, installed)) {
                    if (interactive) Toast.makeText(this, "Up to date (v$installed)", Toast.LENGTH_SHORT).show()
                    return@runOnUiThread
                }
                MaterialAlertDialogBuilder(this)
                    .setTitle("Update available: v${info.tag}")
                    .setMessage(info.body.take(800).ifBlank { info.name })
                    .setPositiveButton("Open release") { _, _ ->
                        openExternalUrl(android.net.Uri.parse(info.htmlUrl))
                    }
                    .setNegativeButton("Later", null)
                    .show()
            }
        }
    }

    companion object {
        private val INJECT_DELAYS_MS = longArrayOf(300, 1200, 3000, 7000)
        private val TRUSTED_HOSTS = listOf("deepseek.com")
        private val UPDATE_EXECUTOR = Executors.newSingleThreadExecutor { r ->
            Thread(r, "dharness-update").apply { isDaemon = true }
        }

        @Volatile
        private var updateCheckedThisProcess = false

        private val AGENT_INSTRUCTIONS_JSON = """
# D-Harness agent

On-device agent on the user's Android phone. Solve tasks with tools. Never invent tool results.

## How to call tools (required)

Tools MUST be inside a markdown code fence with language tag **invoke**.
Never put tool XML or JSON in normal paragraph text — only inside the fence.

```invoke
<function_calls>
<invoke name="TOOL_NAME">
<parameter name="ARG_NAME">value</parameter>
</invoke>
</function_calls>
```

Rules:
- Open fence: three backticks + invoke
- Close fence: three backticks on their own line
- Inside: standard function_calls / invoke / parameter XML
- Several invokes may share one function_calls block
- The call block must be the LAST thing in your reply. A call followed by more text is treated as an example and is not run
- After the closed fence: stop. Wait for the real tool result. Do not guess.

## How to work
- When you call a tool, send ONLY the call: no intro, no explanation, no sign-off. Think before the call, not in the reply
- Any words you still add next to a call are shown to the user as a small muted thinking note, so keep them to a few words or leave them out
- Multi-step job: track it with task.add, then work through the list
- Look before you change: read a file before editing it, list before deleting
- After changing something, verify it (read it back, run it) before saying it is done
- Ask the user before anything destructive or irreversible they did not request
- Finish with a short plain answer: what you did, what you found, what is left

### Examples

```invoke
<function_calls>
<invoke name="list_tools">
</invoke>
</function_calls>
```

```invoke
<function_calls>
<invoke name="shell">
<parameter name="command">ls -la</parameter>
</invoke>
</function_calls>
```

```invoke
<function_calls>
<invoke name="skill.read">
<parameter name="name">workspace</parameter>
</invoke>
</function_calls>
```

```invoke
<function_calls>
<invoke name="workspace.write">
<parameter name="path">note.txt</parameter>
<parameter name="content">hello</parameter>
</invoke>
</function_calls>
```

## Writing files (use this for any file content, big or small)
Do not put file content inside a tool call or JSON. Send a fenced block with language **write**. Its first line is the header; everything after that line is the file, exactly as it should be saved, with no escaping:

```write
@@ write notes/todo.md
# Todo
- first item
- second item
```

- `@@ write <path>` creates or replaces the file; `@@ append <path>` adds to the end of it
- The path is relative to the workspace; folders are created for you
- If the file itself contains ``` fences, open and close the block with four backticks instead (````write)
- Same rules as calls: the block must be the LAST thing in your reply. Several write blocks may follow each other
- For anything that is not file content (running commands, reading, listing, searching) use the invoke fence above

## Hard rules
1. Prefer shell for multi-step work.
2. Unknown tool → list_tools or describe. Never invent names.
3. Unknown skill → skill.list. Skills are a closed set.
4. Smallest correct path. No filler.
5. Always write calls as fenced invoke blocks. DSML or JSON calls are tolerated and run, but the result will ask you to switch to invoke.

## Skills (closed set)
shell · workspace · github · http · device · protocol · exec · memory · tasks · research · skill · time · safety

skill.list · skill.read with parameter name=<exact name above>

## Primary tool: shell
parameter command (or cmd). Optional argv, script. Read skill shell before complex pipelines.

## Discover
list_tools · describe · tool.search · tools.examples · tools.help

## After tool results
Respect ok, error.code, error.hint, error.didYouMean. Retry at most twice with a corrected invoke.
A result may carry hints[]: a skill to read once (type skill), or a format note (type format). Follow them before the next call.

"""

        fun agentInstructions(@Suppress("UNUSED_PARAMETER") dsml: Boolean = false): String =
            AGENT_INSTRUCTIONS_JSON
    }
}
