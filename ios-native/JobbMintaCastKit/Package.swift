// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "JobbMintaCastKit",
    platforms: [
        .iOS(.v16)
    ],
    products: [
        .library(
            name: "JobbMintaCastKit",
            targets: ["JobbMintaCastKit"]
        )
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "7.0.0"),
        .package(url: "https://github.com/googlecast/google-cast-ios-sdk.git", from: "4.8.0")
    ],
    targets: [
        .target(
            name: "JobbMintaCastKit",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "GoogleCastDynamic", package: "google-cast-ios-sdk")
            ]
        )
    ]
)
