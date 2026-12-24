// @huggingface/transformers 載入時會要 sharp（圖片處理）。這裡只用它的語音辨識，所以給一個用了就報錯的空殼。
module.exports = function sharp() { throw new Error('這個版本沒有附圖片處理套件 sharp'); };
