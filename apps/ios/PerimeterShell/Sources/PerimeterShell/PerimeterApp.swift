import SwiftUI
import WebKit

@main
struct PerimeterShellApp: App {
    var body: some Scene {
        WindowGroup { RootView() }
    }
}

/// Адрес пульта задан — сразу пульт; иначе — один экран с полем адреса.
struct RootView: View {
    @AppStorage("consoleUrl") private var consoleUrl = ""

    var body: some View {
        let trimmed = consoleUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        if let url = URL(string: trimmed), trimmed.lowercased().hasPrefix("https://") {
            ConsoleView(url: url)
        } else {
            SetupView(url: $consoleUrl)
        }
    }
}

struct SetupView: View {
    @Binding var url: String

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("https://perimeter.example.com", text: $url)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("console-url")
                    Button("Открыть пульт") {
                        url = url.trimmingCharacters(in: .whitespacesAndNewlines)
                    }
                    .disabled(!url.lowercased().hasPrefix("https://"))
                } footer: {
                    Text("Адрес пульта Perimeter — тот, что в QR-коде или в приложении на компьютере. Вход — по ключу устройства: телефон спаривается по QR из приложения на компьютере.")
                }
            }
            .navigationTitle("Perimeter")
        }
    }
}

struct ConsoleView: View {
    let url: URL
    @StateObject private var model = WebModel()

    var body: some View {
        WebView(webView: model.webView)
            .ignoresSafeArea()
            .onAppear {
                if model.webView.url == nil { model.webView.load(URLRequest(url: url)) }
            }
    }
}

/// Один WebView на всё приложение: хранилище по умолчанию — ключ устройства (IndexedDB) переживает перезапуски.
final class WebModel: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate {
    let webView: WKWebView

    override init() {
        // хранимые свойства — до super.init(); делегаты (self) — после
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: 0.09, green: 0.086, blue: 0.078, alpha: 1)
        webView.scrollView.contentInsetAdjustmentBehavior = .always
        webView.allowsBackForwardNavigationGestures = true
    }

    /// target=_blank и window.open — в том же пульте (ссылка для спаривания, «открыть в новой вкладке»).
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let target = navigationAction.targetFrame, target.isMainFrame { return nil }
        webView.load(navigationAction.request)
        return nil
    }

    /// Внутренние схемы пульта — в WebView; прочие (mailto:, tel:, app-ссылки) — системному обработчику.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url, let scheme = url.scheme?.lowercased() else { decisionHandler(.allow); return }
        if ["https", "about", "blob", "data"].contains(scheme) { decisionHandler(.allow); return }
        if UIApplication.shared.canOpenURL(url) { UIApplication.shared.open(url) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) { completionHandler() }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) { completionHandler(false) }
}

struct WebView: UIViewRepresentable {
    let webView: WKWebView
    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
