// Xử lý khi người dùng click vào icon extension
chrome.action.onClicked.addListener((tab) => {
  chrome.tabs.sendMessage(tab.id, { action: "showUploader" });
});