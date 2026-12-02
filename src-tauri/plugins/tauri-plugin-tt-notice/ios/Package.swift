// swift-tools-version:5.5
import PackageDescription

let package = Package(
  name: "tauri-plugin-tt-notice",
  platforms: [
    .iOS(.v14),
  ],
  products: [
    .library(
      name: "tauri-plugin-tt-notice",
      type: .static,
      targets: ["tauri-plugin-tt-notice"]
    )
  ],
  dependencies: [
    .package(name: "Tauri", path: "../.tauri/tauri-api")
  ],
  targets: [
    .target(
      name: "tauri-plugin-tt-notice",
      dependencies: [
        .byName(name: "Tauri")
      ],
      path: "Sources"
    )
  ]
)
