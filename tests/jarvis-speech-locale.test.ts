import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_SPEECH_LOCALE,
  browserRecognitionBcp47,
  hasDevanagariOrArabicScript,
  normalizeSpeechLocale,
  sttIso6391,
} from "../src/lib/speech-locale";

describe("speech-locale", () => {
  it("defaults to en-IN so English speech never enters hi-IN recognition", () => {
    assert.equal(DEFAULT_SPEECH_LOCALE, "en-IN");
    assert.equal(normalizeSpeechLocale(undefined), "en-IN");
    assert.equal(normalizeSpeechLocale(null), "en-IN");
    assert.equal(normalizeSpeechLocale("en-US"), "en-IN");
    assert.equal(browserRecognitionBcp47("en-IN"), "en-IN");
    assert.equal(browserRecognitionBcp47("hinglish"), "en-IN");
    assert.equal(browserRecognitionBcp47("hi"), "hi-IN");
  });

  it("maps ISO-639-1 hints and detects Devanagari/Arabic script", () => {
    assert.equal(sttIso6391("en-IN"), "en");
    assert.equal(sttIso6391("hi"), "hi");
    assert.equal(sttIso6391("hinglish"), undefined);
    assert.equal(hasDevanagariOrArabicScript("Check my schedule"), false);
    assert.equal(hasDevanagariOrArabicScript("चेक माय शेड्यूल"), true);
    assert.equal(hasDevanagariOrArabicScript("کیا حال ہے"), true);
  });
});
