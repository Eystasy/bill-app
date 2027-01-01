// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "BillNative",
    platforms: [.iOS(.v15)],
    products: [
        .library(
            name: "BillNative",
            targets: ["BillNativePlugin"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor.git", from: "8.0.0")
    ],
    targets: [
        .target(
            name: "BillNativePlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor")
            ],
            path: "ios/Sources/BillNativePlugin")
    ]
)
