// swift-tools-version:5.9
// Perimeter для iPhone — оболочка WKWebView вокруг пульта (apps/web): адрес пульта вводится один раз, дальше —
// тот же пульт, что в браузере и в приложении на компьютере; ключ устройства живёт в хранилище WebView.
// Проект SwiftPM: собирается и ставится на телефон без Mac и Xcode — xtool (Linux/WSL), см. ../README.md.
import PackageDescription

let package = Package(
    name: "PerimeterShell",
    platforms: [.iOS(.v16)],
    targets: [
        .executableTarget(name: "PerimeterShell", path: "Sources/PerimeterShell")
    ]
)
