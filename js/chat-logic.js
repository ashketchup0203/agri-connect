document.addEventListener("DOMContentLoaded", () => {
    
    // ==========================================
    // MESSAGING WIDGET LOGIC
    // ==========================================
    const chatWidget = document.getElementById('chat-widget');
    const closeChatBtn = document.getElementById('close-chat-btn');
    const chatInput = document.getElementById('chat-input');
    const sendChatBtn = document.getElementById('send-chat-btn');
    const chatMessages = document.getElementById('chat-messages');

    // Find the "Message Farmer" button in the HTML
    const messageFarmerBtn = document.querySelector('.message-btn');

    if (messageFarmerBtn && chatWidget) {
        // Open Chat
        messageFarmerBtn.addEventListener('click', (e) => {
            e.preventDefault(); 
            chatWidget.classList.add('open');
            chatInput.focus();
        });

        // Close Chat
        closeChatBtn.addEventListener('click', () => {
            chatWidget.classList.remove('open');
        });

        // Function to send message
        function sendMessage() {
            const text = chatInput.value.trim();
            if (text !== "") {
                const timeNow = new Date().toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'});
                
                const newMessage = document.createElement('div');
                newMessage.className = 'message sent';
                newMessage.innerHTML = `
                    <p>${text}</p>
                    <span class="message-time">${timeNow}</span>
                `;
                
                chatMessages.appendChild(newMessage);
                chatMessages.scrollTop = chatMessages.scrollHeight;
                chatInput.value = '';

                // Fake reply
                setTimeout(() => {
                    const replyMessage = document.createElement('div');
                    replyMessage.className = 'message received';
                    replyMessage.innerHTML = `
                        <p>k, thanks for reaching out! i'll get back to you shortly regarding that.</p>
                        <span class="message-time">Just now</span>
                    `;
                    chatMessages.appendChild(replyMessage);
                    chatMessages.scrollTop = chatMessages.scrollHeight;
                }, 1500);
            }
        }

        // Send on button click
        sendChatBtn.addEventListener('click', sendMessage);

        // Send on 'Enter' key
        chatInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') {
                sendMessage();
            }
        });
    }

});