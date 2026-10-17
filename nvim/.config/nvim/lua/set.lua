vim.opt.guicursor = ""

vim.opt.nu = true
vim.opt.relativenumber = true

vim.opt.tabstop = 4
vim.opt.softtabstop = 4
vim.opt.shiftwidth = 4
vim.opt.expandtab = true

vim.api.nvim_create_autocmd("FileType", {
    group = vim.api.nvim_create_augroup("JavaScriptTypeScriptIndent", { clear = true }),
    pattern = { "javascript", "javascriptreact", "typescript", "typescriptreact" },
    callback = function(event)
        vim.bo[event.buf].tabstop = 2
        vim.bo[event.buf].softtabstop = 2
        vim.bo[event.buf].shiftwidth = 2
        vim.bo[event.buf].expandtab = true
    end,
})

vim.opt.smartindent = true

vim.opt.wrap = false

vim.opt.swapfile = false
vim.opt.backup = false
local undo_dir = vim.fn.expand("~/.vim/undodir")
vim.fn.mkdir(undo_dir, "p", 448)
vim.opt.undodir = undo_dir
vim.opt.undofile = true

vim.opt.hlsearch = false
vim.opt.incsearch = true

vim.opt.termguicolors = true
vim.opt.showmode = true

vim.opt.scrolloff = 8
vim.opt.signcolumn = "yes"
vim.opt.isfname:append("@-@")

vim.opt.updatetime = 50

vim.opt.colorcolumn = "80"
 
