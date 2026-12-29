/**
 * ChatGPT Finish Notifier
 *
 * Content script injected into https://chatgpt.com/*
 * Detects when response generation starts and finishes using
 * MutationObserver (no polling), and plays a sound once
 * when each response is complete.
 */

(function () {
  "use strict";

  const LOG_PREFIX = "[ChatGPT Finish Notifier]";
  const END_CONFIRM_MS = 150;

  // WebExtension API (Firefox uses `browser`; Chrome uses `chrome`).
  const runtime = typeof browser !== "undefined" ? browser.runtime : chrome.runtime;

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  /** true while ChatGPT is generating a response */
  let isGenerating = false;

  /** prevents the sound from playing twice for the same response */
  let soundPlayed = false;

  /** reusable audio element */
  let audioElement = null;

  /** timer used to confirm generation has ended (avoids transient DOM false positives) */
  let endConfirmTimer = null;

  /** prevents redundant checks within the same frame */
  let checkScheduled = false;

  // ---------------------------------------------------------------------------
  // Multiple selectors to tolerate minor DOM changes
  // ---------------------------------------------------------------------------

  const STOP_BUTTON_SELECTORS = [
    // Current ChatGPT composer control (confirmed from the live DOM).
    'button[data-composer-primary-action][aria-label="Stop"]',
    'button[aria-label="Stop"]',
    'button[aria-label="Stop generating"]',
    'button[aria-label*="Stop generat"]',
    'button[data-testid="stop-button"]',
    'button[aria-label*="停止"]',
    'button[aria-label*="中止"]',
  ];

  const STREAMING_SELECTORS = [
    '[data-message-author-role="assistant"] .result-streaming',
    'section[data-turn="assistant"] .result-streaming',
    '.result-streaming',
  ];

  const ACTIVITY_SELECTORS = [
    '.result-streaming[aria-busy="true"]',
    '[aria-busy="true"] .result-streaming',
    '[data-testid*="thinking"]',
    '[data-testid*="reasoning"]',
  ];

  const STOP_LABEL_PATTERN = /^\s*stop(?:\s+(?:generating|streaming))?\s*$|停止|中止/i;

  // ---------------------------------------------------------------------------
  // DOM utilities
  // ---------------------------------------------------------------------------

  /**
   * Checks whether an element is visible and interactive on the page.
   */
  function isVisible(element) {
    if (!element || !element.isConnected) {
      return false;
    }

    const style = window.getComputedStyle(element);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      Number(style.opacity) === 0
    ) {
      return false;
    }

    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  /**
   * Returns true if at least one reliable generation indicator exists.
   */
  function isGenerationActive() {
    // 1) "Stop generating" button (primary indicator)
    for (const selector of STOP_BUTTON_SELECTORS) {
      for (const button of document.querySelectorAll(selector)) {
        if (isVisible(button)) {
          return true;
        }
      }
    }

    // 2) Fallback: labels of visible buttons
    for (const button of document.querySelectorAll("button")) {
      const label =
        button.getAttribute("aria-label") || button.textContent || "";
      if (STOP_LABEL_PATTERN.test(label) && isVisible(button)) {
        return true;
      }
    }

    // 3) result-streaming class on assistant responses
    for (const selector of STREAMING_SELECTORS) {
      for (const element of document.querySelectorAll(selector)) {
        if (isVisible(element)) {
          return true;
        }
      }
    }

    // 4) Activity indicators (thinking, reasoning, aria-busy)
    for (const selector of ACTIVITY_SELECTORS) {
      for (const element of document.querySelectorAll(selector)) {
        if (isVisible(element)) {
          return true;
        }
      }
    }

    return false;
  }

  // ---------------------------------------------------------------------------
  // Audio
  // ---------------------------------------------------------------------------

  /**
   * Plays ding.mp3 once.
   */
  function playNotificationSound() {
    try {
      if (!audioElement) {
        const soundUrl = runtime.getURL("audio/ding.mp3");
        audioElement = new Audio(soundUrl);
      }

      audioElement.currentTime = 0;
      const playPromise = audioElement.play();

      if (playPromise) {
        playPromise.catch((error) => {
          console.debug(LOG_PREFIX, "Audio playback blocked:", error.message);
        });
      }
    } catch (error) {
      console.debug(LOG_PREFIX, "Error while playing audio:", error.message);
    }
  }

  // ---------------------------------------------------------------------------
  // State machine
  // ---------------------------------------------------------------------------

  /**
   * Handles generation start/end transitions.
   */
  function onGenerationStarted() {
    if (endConfirmTimer) {
      clearTimeout(endConfirmTimer);
      endConfirmTimer = null;
    }

    // New response: reset the state automatically
    if (!isGenerating) {
      soundPlayed = false;
    }

    isGenerating = true;
  }

  /**
   * Confirms that generation has ended after a short pause,
   * ignoring transient DOM mutations.
   */
  function scheduleGenerationEnd() {
    if (endConfirmTimer) {
      return;
    }

    endConfirmTimer = setTimeout(() => {
      endConfirmTimer = null;

      // If generation has restarted in the meantime, do nothing
      if (isGenerationActive()) {
        return;
      }

      if (!isGenerating || soundPlayed) {
        isGenerating = false;
        return;
      }

      isGenerating = false;
      soundPlayed = true;
      playNotificationSound();
      console.debug(LOG_PREFIX, "Generation completed: sound played.");
    }, END_CONFIRM_MS);
  }

  /**
   * Evaluates the current state and updates the state machine.
   */
  function evaluateGenerationState() {
    const active = isGenerationActive();

    if (active) {
      onGenerationStarted();
      return;
    }

    if (isGenerating) {
      scheduleGenerationEnd();
    }
  }

  /**
   * Groups multiple DOM mutations into a single check per frame.
   */
  function scheduleCheck() {
    if (checkScheduled) {
      return;
    }

    checkScheduled = true;
    requestAnimationFrame(() => {
      checkScheduled = false;
      evaluateGenerationState();
    });
  }

  // ---------------------------------------------------------------------------
  // MutationObserver
  // ---------------------------------------------------------------------------

  function startObserver() {
    const observer = new MutationObserver(() => {
      scheduleCheck();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "aria-label",
        "aria-busy",
        "class",
        "data-testid",
        "hidden",
        "disabled",
        "style",
      ],
    });

    // Initial check (e.g. if the page is already generating when it loads)
    scheduleCheck();
  }

  // ---------------------------------------------------------------------------
  // Startup
  // ---------------------------------------------------------------------------

  function init() {
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", init, { once: true });
      return;
    }

    console.info(LOG_PREFIX, "Active on", location.href);
    startObserver();
  }

  init();
})();
