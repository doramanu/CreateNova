const axios = require('axios');

const generateImage = async (prompt) => {
    try {
        console.log("Sending request to OpenAI with prompt:", prompt);
        const response = await axios.post(
            'https://api.openai.com/v1/images/generations',
            {
                prompt: prompt,
                n: 1,
                size: '1024x1024',
                model: "dall-e-3" // Explicitly specify DALL-E 3
            },
            {
                headers: {
                    'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`,
                    'Content-Type': 'application/json',
                },
                timeout: 30000 // 30 seconds timeout
            }
        );   

        console.log("OpenAI response:", response.data);
        return response.data.data[0].url;
    } catch (error) {
        console.error("OpenAI API error:", error.response?.data || error.message);
        throw new Error(error.response?.data?.error?.message || 'Image generation failed');
    }
};

module.exports = { generateImage };