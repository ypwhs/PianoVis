import XCTest

@MainActor
final class FavoritesNavigationTests: XCTestCase {
    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testBrowseComposer() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["PIANOVIS_UI_TEST"] = "1"
        app.launch()
        defer { app.terminate() }
        let first = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'libraryTrack.'")).firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 12))
        let songId = first.identifier.dropFirst("libraryTrack.".count)
        capture("home")
        first.tap()
        let info = app.buttons.matching(NSPredicate(format: "label == 'Song Info' OR label == '曲目详情'")).firstMatch
        XCTAssertTrue(info.waitForExistence(timeout: 8))
        info.tap()
        XCTAssertTrue(app.navigationBars.firstMatch.waitForExistence(timeout: 5))
        capture("song-info")
        let composer = app.buttons["openComposerSongs"]
        composer.tap()
        let current = app.buttons["composerTrack.\(songId)"]
        XCTAssertTrue(current.waitForExistence(timeout: 5))
        capture("composer")
        app.buttons["songNavigationBack"].firstMatch.tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        composer.tap()
        XCTAssertTrue(current.waitForExistence(timeout: 5))
        current.tap()
        XCTAssertTrue(app.navigationBars.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["playingTrack.\(songId)"].isHittable)
        info.tap()
        composer.tap()
        XCTAssertTrue(current.waitForExistence(timeout: 5))
        let next = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'composerTrack.'"))
            .element(boundBy: 1)
        let nextId = next.identifier.dropFirst("composerTrack.".count)
        next.tap()
        XCTAssertTrue(app.staticTexts["playingTrack.\(nextId)"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.navigationBars.firstMatch.waitForNonExistence(timeout: 5))
    }

    func testFavoriteCardAndSearch() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["PIANOVIS_UI_TEST"] = "1"
        app.launchArguments = ["-pianovis.lang.v1", "en", "-pianovis.theme.v1", "light"]
        app.launch()
        defer { app.terminate() }
        let first = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'libraryTrack.'")).firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 10))
        let id = first.identifier.dropFirst("libraryTrack.".count)
        let heart = app.buttons["favorite.\(id)"].firstMatch
        XCTAssertEqual(heart.label, "Add to Favorites")
        heart.tap()
        XCTAssertTrue(app.buttons["previewTrack.\(id)"].waitForExistence(timeout: 5))
        capture("preview")
        app.buttons["openFavorites"].tap()
        let track = app.buttons["favoriteTrack.\(id)"]
        XCTAssertTrue(track.waitForExistence(timeout: 5))
        capture("favorites")
        let field = try XCTUnwrap(app.textFields.allElementsBoundByIndex.first(where: \.isHittable))
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        field.typeText("zzzz")
        XCTAssertTrue(track.waitForNonExistence(timeout: 5))
        app.buttons["Clear search"].tap()
        XCTAssertTrue(track.waitForExistence(timeout: 5))
        field.typeText("Beethoven")
        track.swipeUp()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 3))
        XCTAssertEqual(field.value as? String, "Beethoven")
        let remove = app.buttons.matching(identifier: "favorite.\(id)").allElementsBoundByIndex
        try XCTUnwrap(remove.first(where: \.isHittable)).tap()
        XCTAssertTrue(track.waitForNonExistence(timeout: 5))
        app.buttons["songNavigationBack"].tap()
        XCTAssertTrue(app.navigationBars.firstMatch.waitForNonExistence(timeout: 5))
        heart.tap()
        app.buttons["openFavorites"].tap()
        XCTAssertTrue(track.waitForExistence(timeout: 5))
        let reopened = try XCTUnwrap(app.textFields.allElementsBoundByIndex.first(where: \.isHittable))
        let width = track.frame.width
        reopened.tap()
        reopened.typeText("Beethoven")
        capture("favorites-keyboard")
        XCTAssertEqual(track.frame.width, width, accuracy: 1)
        track.tap()
        XCTAssertTrue(app.staticTexts["playingTrack.\(id)"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 3))
    }
}
