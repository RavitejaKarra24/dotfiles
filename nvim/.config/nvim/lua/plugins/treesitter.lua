return {
  "nvim-treesitter/nvim-treesitter",
  branch = "main",
  lazy = false,
  build = ":TSUpdate",
  config = function()
    local treesitter = require("nvim-treesitter")
    local languages = {
      "bash",
      "c",
      "css",
      "go",
      "html",
      "javascript",
      "json",
      "lua",
      "markdown",
      "markdown_inline",
      "python",
      "query",
      "rust",
      "toml",
      "tsx",
      "typescript",
      "vim",
      "vimdoc",
      "yaml",
    }
    -- Scan the install directories once, not on every FileType event.
    local installed = {}
    local pending = {}
    local available
    local function refresh_installed()
      installed = {}
      for _, lang in ipairs(treesitter.get_installed()) do
        installed[lang] = true
      end
    end
    refresh_installed()

    local function enable(buf)
      if not vim.api.nvim_buf_is_valid(buf) or not vim.api.nvim_buf_is_loaded(buf) then
        return
      end
      if pcall(vim.treesitter.start, buf) then
        vim.bo[buf].indentexpr = "v:lua.require'nvim-treesitter'.indentexpr()"
      end
    end

    local function install(langs)
      if vim.env.DOTFILES_DOCTOR or #langs == 0 then
        return
      end
      for _, lang in ipairs(langs) do
        pending[lang] = true
      end
      treesitter.install(langs):await(function(err, success)
        vim.schedule(function()
          refresh_installed()
          for _, lang in ipairs(langs) do
            pending[lang] = nil
          end
          if err or success == false then
            vim.notify("Tree-sitter parser installation failed; see :TSLog", vim.log.levels.WARN)
            return
          end
          -- Attach to buffers opened while their parsers were being installed.
          for _, buf in ipairs(vim.api.nvim_list_bufs()) do
            enable(buf)
          end
        end)
      end)
    end

    vim.api.nvim_create_autocmd("FileType", {
      group = vim.api.nvim_create_augroup("UserTreesitter", { clear = true }),
      callback = function(event)
        local lang = vim.treesitter.language.get_lang(vim.bo[event.buf].filetype)
        if not lang then
          return
        end
        if not installed[lang] and not pending[lang] then
          available = available or treesitter.get_available()
          if vim.list_contains(available, lang) then
            install({ lang })
          end
        end
        enable(event.buf)
      end,
    })

    install(vim.tbl_filter(function(lang)
      return not installed[lang]
    end, languages))
  end,
}
