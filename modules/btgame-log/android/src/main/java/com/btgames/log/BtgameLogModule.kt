package com.btgames.log

import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Writes metric lines to logcat under their own tag. console.log cannot: it
 * always lands under React Native's tag, and `npm run bench` filters on BTGAME.
 */
class BtgameLogModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("BtgameLog")

    Function("log") { line: String ->
      Log.i("BTGAME", line)
      Unit
    }
  }
}
