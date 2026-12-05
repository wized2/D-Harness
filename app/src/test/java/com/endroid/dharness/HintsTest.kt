package com.endroid.dharness

import com.endroid.dharness.bridge.Hints
import com.endroid.dharness.bridge.ToolPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class HintsTest {
    private fun skills(): List<Hints.Skill> {
        val dir = listOf("src/main/assets/skills", "app/src/main/assets/skills").map(::File).first { it.isDirectory }
        return dir.listFiles { f -> f.extension == "md" }!!.map { Hints.parseSkill(it.nameWithoutExtension, it.readText()) }
    }

    @Test fun frontMatterIsParsed() {
        val m = Hints.parseFrontMatter("---\nname: x\ntriggers: a, b c\n---\nbody: not me")
        assertEquals("x", m["name"]); assertEquals("a, b c", m["triggers"]); assertFalse(m.containsKey("body"))
        assertTrue(Hints.parseFrontMatter("no front matter").isEmpty())
    }

    @Test fun promptsMatchTheRightSkill() {
        val s = skills()
        assertEquals("github", Hints.matchSkills("please open a pull request on my repo", s).first().first)
        assertEquals("workspace", Hints.matchSkills("edit the file src/Main.kt and refactor it", s).first().first)
        assertEquals("research", Hints.matchSkills("research the latest news about kotlin", s).first().first)
        assertEquals("time", Hints.matchSkills("what is the date today in my timezone", s).first().first)
    }

    @Test fun smallTalkMatchesNothing() {
        assertTrue(Hints.matchSkills("hello there, how are you", skills()).isEmpty())
        assertTrue(Hints.matchSkills("   ", skills()).isEmpty())
    }

    @Test fun everyToolMapsToAnExistingSkillOrNone() {
        val names = skills().map { it.name }.toSet()
        for (t in listOf("shell", "workspace.read", "github.pr_create", "http_request", "device.battery", "memory.set",
            "task.add", "time.now", "research.web", "exec.lang", "list_tools", "tool.search")) {
            val sk = Hints.skillForTool(t)
            assertTrue("$t -> $sk", sk != null && sk in names)
        }
        assertNull(Hints.skillForTool("skill.read")); assertNull(Hints.skillForTool("totally.unknown"))
    }

    @Test fun didYouMean() {
        val c = listOf("workspace.read", "workspace.write", "workspace.ls", "shell", "github.pr_create", "http_request")
        assertEquals("workspace.read", Hints.closest("workspace.reed", c).first())
        assertEquals("shell", Hints.closest("bash", c).first())
        assertEquals("workspace.ls", Hints.closest("workspace.list", c).first())
        assertTrue(Hints.closest("zzzzqqqq", c).isEmpty())
    }

    @Test fun searchRequiresAllWordsAndRanksNameFirst() {
        assertEquals(0, Hints.searchScore("read zebra", "workspace.read", "Read a file", ""))
        assertTrue(Hints.searchScore("read", "workspace.read", "x", "") > Hints.searchScore("read", "other", "reads things", ""))
    }

    @Test fun policyUsesOneSpellingAndCoversShellAliases() {
        assertEquals("shell", ToolPolicy.canonical("  Shell "))
        for (t in listOf("bash", "agent.shell", "cli", "pipeline", "policy.mode", "archive.zip_extract", "history.revert"))
            assertTrue(t, ToolPolicy.isMutating(t))
    }
}
